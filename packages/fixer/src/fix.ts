import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { Budget, DEFAULT_MODEL, runAgent, type ToolUse } from "@sentinel/agent";
import type { Finding } from "@sentinel/crawler";
import type { Diagnosis } from "@sentinel/diagnosis";
import { Source } from "@sentinel/diagnosis/source";
import { applyEdits, blobSha, createPatch } from "./edits.ts";
import { openingMessage, SYSTEM, WRAP_UP, type Explained } from "./prompt.ts";
import { parseCall, tools, type ToolCall } from "./tools.ts";
import type { Fix } from "./types.ts";
import { Rejection, Workshop, type Target } from "./verify.ts";

const MAX_TURNS = 30;
/** Each attempt builds and crawls the app, which takes about a minute. */
const MAX_ATTEMPTS = 4;
/** Keeps one hard problem from using up what the others need. */
const MAX_PER_FIX_USD = 1;

interface Shared {
  budgetUsd: number;
  model?: string;
  /** Defaults to a client that reads its credentials from the environment. */
  client?: Anthropic;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export interface FixOptions extends Shared {
  workshop: Workshop;
  source: Source;
  appPath: string;
}

type Verified = Omit<Extract<Fix, { status: "verified" }>, "costUsd" | "turns" | "attempts">;

/** Carries out the model's tool calls for one problem, and judges its fixes. */
class Repair {
  verified: Verified | undefined;
  attempts = 0;
  /** Why the last attempt was turned down. */
  rejection: string | undefined;
  /** Set if the checks themselves stopped working. No fix is to blame for that. */
  broken: string | undefined;
  readonly #finding: Finding;
  readonly #diagnosis: Explained;
  readonly #options: FixOptions;

  constructor(finding: Finding, diagnosis: Explained, options: FixOptions) {
    this.#finding = finding;
    this.#diagnosis = diagnosis;
    this.#options = options;
  }

  get done(): boolean {
    return Boolean(this.verified ?? this.broken) || this.attempts >= MAX_ATTEMPTS;
  }

  async run({ name, input }: ToolUse): Promise<string> {
    const call = parseCall(name, input);
    if (typeof call === "string") throw new Error(call);
    if (this.done) throw new Error("The work on this problem is over.");
    switch (call.name) {
      case "read_file":
        return this.#options.source.read(call.input.file, call.input.from_line);
      case "search_code":
        return this.#options.source.search(call.input.text);
      case "propose_fix":
        return this.#propose(call.input);
    }
  }

  async #propose(input: Extract<ToolCall, { name: "propose_fix" }>["input"]): Promise<string> {
    const { source, appPath, workshop, onProgress, signal } = this.#options;
    const { summary, explanation, edits } = input;
    const changes = applyEdits(source, edits);
    const patch = createPatch(changes, appPath);
    this.attempts += 1;
    onProgress?.(`Fix: ${this.#finding.id}, checking attempt ${this.attempts}`);
    try {
      const proof = await workshop.verify(changes, this.#finding, this.#diagnosis.test);
      const name = (file: string) => path.posix.join(appPath, file);
      this.verified = {
        status: "verified",
        summary,
        explanation,
        patch,
        files: changes.map(({ file }) => name(file)),
        originals: Object.fromEntries(
          changes.map(({ file, before }) => [name(file), blobSha(before)]),
        ),
        proof,
      };
      return "The fix passed every check.";
    } catch (error) {
      signal?.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof Rejection) this.rejection = message;
      else this.broken = message;
      throw error;
    }
  }
}

const STOPPED = {
  finished: "The AI couldn't fix this problem.",
  budget: "The AI budget ran out before a fix passed the checks.",
  "turn-limit": "No fix passed the checks within the AI's turn limit.",
  refused: "The model declined to fix this problem.",
  error: "The Claude API failed.",
};

/** Tries to fix one diagnosed problem. Only returns a fix that passed every check. */
export async function fix(
  finding: Finding,
  diagnosis: Explained,
  options: FixOptions,
): Promise<Fix & { apiFailed: boolean }> {
  const { workshop, source, model = DEFAULT_MODEL, signal } = options;
  const none = { status: "none" as const, costUsd: 0, turns: 0, attempts: 0, apiFailed: false };
  if (!(await workshop.reproduces(diagnosis.test))) {
    const reason = "The test doesn't fail on a new copy of the app, so it can't prove a fix.";
    return { ...none, reason };
  }

  const budget = new Budget(options.budgetUsd, model);
  const repair = new Repair(finding, diagnosis, options);
  const result = await runAgent({
    client: options.client ?? new Anthropic(),
    model,
    budget,
    system: SYSTEM,
    tools,
    opening: openingMessage(finding, diagnosis, source.list()),
    wrapUp: WRAP_UP,
    maxTurns: MAX_TURNS,
    signal,
    runTool: (call) => repair.run(call),
    isDone: () => repair.done,
  });

  const shared = {
    costUsd: budget.totals.costUsd,
    turns: result.turns,
    attempts: repair.attempts,
    apiFailed: result.stopped === "error",
  };
  if (repair.verified) return { ...repair.verified, ...shared };
  return { status: "none", reason: explain(repair, result), ...shared };
}

function explain(repair: Repair, result: Awaited<ReturnType<typeof runAgent>>): string {
  if (repair.broken) return `The fix couldn't be checked: ${repair.broken}`;
  if (result.error) return result.error;
  if (result.text.trim()) return result.text.trim();
  if (repair.attempts >= MAX_ATTEMPTS) {
    return `None of the ${MAX_ATTEMPTS} fixes it tried passed the checks. The last one: ${repair.rejection}`;
  }
  return STOPPED[result.stopped];
}

export interface FixAllOptions extends Shared, Omit<Target, "signal"> {
  /** Everything that's known to be wrong with the app, also what has no diagnosis. */
  findings: Finding[];
  diagnoses: Map<string, Diagnosis>;
  onFix?: (finding: Finding, fix: Fix) => void | Promise<void>;
}

/** Fixes diagnosed problems one by one until the budget is used up. Changes nothing in the repo. */
export async function fixAll(options: FixAllOptions): Promise<Map<string, Fix>> {
  const { repoDir, appPath, caFile, findings, diagnoses, onFix, ...shared } = options;
  const { signal, onProgress } = shared;
  const results = new Map<string, Fix>();
  const work = findings.flatMap((finding) => {
    const diagnosis = diagnoses.get(finding.id);
    return diagnosis?.status === "explained" ? [{ finding, diagnosis }] : [];
  });
  if (work.length === 0) return results;

  let left = options.budgetUsd;
  let failure: string | undefined;
  let workshop: Workshop | undefined;
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    onProgress?.("Fix: starting an unchanged copy of the app to compare with");
    const source = await Source.load(path.join(repoDir, appPath));
    try {
      workshop = await Workshop.open({ repoDir, appPath, caFile, signal }, findings);
    } catch (error) {
      signal?.throwIfAborted();
      failure = `Fixes couldn't be checked: ${messageOf(error)}`;
    }

    for (const [index, { finding, diagnosis }] of work.entries()) {
      let result: Fix;
      const none = { status: "none" as const, costUsd: 0, turns: 0, attempts: 0 };
      if (failure || !workshop) {
        result = { ...none, reason: failure ?? "" };
      } else {
        onProgress?.(`Fix: ${finding.id}, ${index + 1} of ${work.length}`);
        try {
          const { apiFailed, ...rest } = await fix(finding, diagnosis, {
            ...shared,
            workshop,
            source,
            appPath,
            budgetUsd: Math.min(left, MAX_PER_FIX_USD),
          });
          result = rest;
          // The rest would most likely fail in the same way.
          if (apiFailed && rest.status === "none") failure = rest.reason;
        } catch (error) {
          signal?.throwIfAborted();
          result = { ...none, reason: messageOf(error) };
        }
        left -= result.costUsd;
      }
      results.set(finding.id, result);
      await onFix?.(finding, result);
    }
  } finally {
    await workshop?.close();
  }
  return results;
}

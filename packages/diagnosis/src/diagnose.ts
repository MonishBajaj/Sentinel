import Anthropic from "@anthropic-ai/sdk";
import { Budget, DEFAULT_MODEL, runAgent, type ToolUse } from "@sentinel/agent";
import type { Finding } from "@sentinel/crawler";
import { observe, type Observation } from "./observe.ts";
import { openingMessage, SYSTEM, WRAP_UP } from "./prompt.ts";
import { runSpec } from "./run-spec.ts";
import { Source } from "./source.ts";
import { renderSpec } from "./spec.ts";
import { parseCall, tools, type ToolCall } from "./tools.ts";
import type { Diagnosis, ReproductionTest } from "./types.ts";

const MAX_TURNS = 40;
const MAX_CAUSES = 5;
const MAX_CAUSE_LINES = 40;
/** Keeps one hard problem from using up what the others need. */
const MAX_PER_FINDING_USD = 1;

interface Shared {
  url: string;
  source: Source;
  budgetUsd: number;
  model?: string;
  serverLog?: string;
  signal?: AbortSignal;
  /** Defaults to a client that reads its credentials from the environment. */
  client?: Anthropic;
}

type Submission = Omit<Extract<Diagnosis, { status: "explained" }>, "costUsd" | "turns">;

/** Carries out the model's tool calls for one finding, and checks its claims. */
class Investigation {
  submission: Submission | undefined;
  #test: ReproductionTest | undefined;
  readonly #finding: Finding;
  readonly #observation: Observation;
  readonly #options: Shared;

  constructor(finding: Finding, observation: Observation, options: Shared) {
    this.#finding = finding;
    this.#observation = observation;
    this.#options = options;
  }

  async run({ name, input }: ToolUse): Promise<string> {
    const call = parseCall(name, input);
    if (typeof call === "string") throw new Error(call);
    if (this.submission) throw new Error("The diagnosis was already handed in.");
    switch (call.name) {
      case "read_file":
        return this.#options.source.read(call.input.file, call.input.from_line);
      case "search_code":
        return this.#options.source.search(call.input.text);
      case "try_test":
        return this.#tryTest(call.input);
      case "submit_diagnosis":
        return this.#submit(call.input);
    }
  }

  async #tryTest(input: Extract<ToolCall, { name: "try_test" }>["input"]): Promise<string> {
    const shows = input.shows.filter((item) => item.trim());
    const hides = input.hides.filter((item) => item.trim());
    if (shows.length === 0 && input.controls.every(({ state }) => state === "absent")) {
      throw new Error(
        "Also check for something that is on the page when it works, or a blank page would pass.",
      );
    }
    this.#test = undefined;
    const spec = renderSpec(input.name, this.#finding, this.#observation.steps, {
      ...input,
      shows,
      hides,
    });
    const attempts = await runSpec(spec, this.#options.url, this.#options.signal);

    const broken = attempts.find((attempt) => attempt.outcome === "broken");
    if (broken)
      throw new Error(`The test failed before it reached your checks:\n${broken.message}`);
    const failures = attempts.filter((attempt) => attempt.outcome === "failed");
    if (failures.length === 0) {
      throw new Error("The test passes on the app as it is, so it doesn't show the problem.");
    }
    if (failures.length < attempts.length) {
      throw new Error(
        `The test only failed in ${failures.length} of ${attempts.length} runs, so it can't be relied on. Failure:\n${failures[0].message}`,
      );
    }
    const failure = failures[0].message;
    this.#test = { name: input.name, ...spec, failure, runs: attempts.length };
    return `The test failed on a check in all ${attempts.length} runs:\n${failure}`;
  }

  #submit(input: Extract<ToolCall, { name: "submit_diagnosis" }>["input"]): string {
    if (!this.#test) throw new Error("First use try_test until a test fails as it should.");
    if (input.causes.length === 0) throw new Error("Name the code that causes the problem.");
    const causes = input.causes
      .slice(0, MAX_CAUSES)
      .map(({ file, code }) => this.#options.source.locate(file, code));
    if (causes.some(({ startLine, endLine }) => endLine - startLine >= MAX_CAUSE_LINES)) {
      throw new Error("That's too much code. Quote only the lines that are wrong.");
    }
    this.submission = {
      status: "explained",
      summary: input.summary,
      explanation: input.explanation,
      causes,
      test: this.#test,
    };
    return "Accepted.";
  }
}

const STOPPED = {
  finished: "The AI couldn't explain this problem.",
  budget: "The AI budget ran out before the cause was found.",
  "turn-limit": "The AI didn't find the cause within its turn limit.",
  refused: "The model declined to look into this problem.",
  error: "The Claude API failed.",
};

/**
 * Finds the root cause of one finding in the source code, and writes a test that fails
 * because of it. The source and the page text are sent to the Claude API.
 */
export async function diagnose(
  finding: Finding,
  options: Shared,
): Promise<Diagnosis & { apiFailed: boolean }> {
  const { model = DEFAULT_MODEL, signal, source } = options;
  const budget = new Budget(options.budgetUsd, model);
  const observation = await observe(options.url, finding, signal);
  const investigation = new Investigation(finding, observation, options);
  const result = await runAgent({
    client: options.client ?? new Anthropic(),
    model,
    budget,
    system: SYSTEM,
    tools,
    opening: openingMessage(finding, observation, source.list(), options.serverLog),
    wrapUp: WRAP_UP,
    maxTurns: MAX_TURNS,
    signal,
    runTool: (call) => investigation.run(call),
    isDone: () => investigation.submission !== undefined,
  });

  const shared = {
    costUsd: budget.totals.costUsd,
    turns: result.turns,
    apiFailed: result.stopped === "error",
  };
  if (investigation.submission) return { ...investigation.submission, ...shared };
  const reason = result.error || result.text.trim() || STOPPED[result.stopped];
  return { status: "unexplained", reason, ...shared };
}

export interface DiagnoseOptions extends Omit<Shared, "source"> {
  findings: Finding[];
  /** Folder with the app's source code. */
  appDir: string;
  onProgress?: (message: string) => void;
  onDiagnosis?: (finding: Finding, diagnosis: Diagnosis) => void | Promise<void>;
}

/** Diagnoses confirmed findings one by one until the budget is used up. */
export async function diagnoseAll(options: DiagnoseOptions): Promise<Map<string, Diagnosis>> {
  const { findings, appDir, onProgress, onDiagnosis, budgetUsd, ...shared } = options;
  const results = new Map<string, Diagnosis>();
  // A problem that comes and goes can't be shown by a test that always fails.
  const confirmed = findings.filter((finding) => finding.status === "confirmed");
  if (confirmed.length === 0) return results;

  const source = await Source.load(appDir);
  let left = budgetUsd;
  let failure: string | undefined;
  for (const [index, finding] of confirmed.entries()) {
    let diagnosis: Diagnosis;
    if (failure) {
      diagnosis = { status: "unexplained", reason: failure, costUsd: 0, turns: 0 };
    } else {
      onProgress?.(`Diagnosis: ${finding.id}, ${index + 1} of ${confirmed.length}`);
      try {
        const limit = Math.min(left, MAX_PER_FINDING_USD);
        const { apiFailed, ...result } = await diagnose(finding, {
          ...shared,
          source,
          budgetUsd: limit,
        });
        diagnosis = result;
        // The rest would most likely fail in the same way.
        if (apiFailed && result.status === "unexplained") failure = result.reason;
      } catch (error) {
        options.signal?.throwIfAborted();
        // One problem that can't be replayed any more shouldn't end the run.
        const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
        diagnosis = { status: "unexplained", reason, costUsd: 0, turns: 0 };
      }
      left -= diagnosis.costUsd;
    }
    results.set(finding.id, diagnosis);
    await onDiagnosis?.(finding, diagnosis);
  }
  return results;
}

import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { Browser } from "playwright";
import { describeStep, type Finding, type Step } from "@sentinel/crawler";
import { launchBrowser, pathOf } from "@sentinel/crawler/browser";
import { Budget, type Totals } from "./cost.ts";
import { flatten } from "./page-text.ts";
import { openingMessage, SYSTEM, WRAP_UP } from "./prompt.ts";
import { replay, Session } from "./session.ts";
import { parseCall, tools, type ToolCall } from "./tools.ts";

export const DEFAULT_MODEL = "claude-opus-5-6";

const REPLAYS = 3;
const MAX_OUTPUT = 16_000;
/** With less room than this, an answer would probably be cut off and wasted. */
const MIN_OUTPUT = 3_000;
const WRAP_UP_AT = 0.75;
const MAX_SCHEMA_RETRIES = 2;

export interface ExploreOptions {
  url: string;
  /** The most this may cost, in US dollars. */
  budgetUsd: number;
  model?: string;
  maxTurns?: number;
  /** What the crawler learned. */
  paths?: string[];
  known?: Finding[];
  outDir?: string;
  signal?: AbortSignal;
  /** Defaults to a client that reads its credentials from the environment. */
  client?: Anthropic;
  onProgress?: (message: string) => void;
  onFinding?: (finding: Finding) => void | Promise<void>;
}

export type StopReason = "finished" | "budget" | "turn-limit" | "refused" | "error";

export interface ExploreStats extends Totals {
  model: string;
  budgetUsd: number;
  turns: number;
  /** Reports turned down because the evidence didn't show up again. */
  rejected: number;
  stopped: StopReason;
  error?: string;
}

export interface ExploreResult {
  findings: Finding[];
  /** What the explorer says it covered. */
  summary: string;
  /** One line for each thing it did, in order. */
  log: string[];
  stats: ExploreStats;
}

type ReportInput = Extract<ToolCall, { name: "report_bug" }>["input"];

/** Holds the browser side: carries out the model's tool calls and checks its reports. */
class Explorer {
  readonly findings: Finding[] = [];
  readonly log: string[] = [];
  rejected = 0;
  /** Everything shown to the model, for checking quotes. */
  #seen = "";
  #session: Session | undefined;
  readonly #browser: Browser;
  readonly #options: ExploreOptions;
  readonly #origin: string;
  readonly #startPath: string;

  constructor(browser: Browser, options: ExploreOptions) {
    this.#browser = browser;
    this.#options = options;
    this.#origin = new URL(options.url).origin;
    this.#startPath = pathOf(options.url, this.#origin) ?? "/";
  }

  async startOver(): Promise<string> {
    await this.#session?.close();
    this.#session = await Session.open(this.#browser, this.#origin);
    await this.#session.do({ type: "visit", path: this.#startPath });
    return this.#look();
  }

  async #look(): Promise<string> {
    const text = await this.#session!.look();
    this.#seen += `\n${text}`;
    return text;
  }

  /** Runs the calls of one turn in order. After a failure, the rest are skipped. */
  async runAll(calls: Anthropic.Beta.BetaToolUseBlock[]) {
    // Reference numbers belong to the page the model saw when it wrote these calls.
    const refs = this.#session!.refs;
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    let failed = false;
    for (const block of calls) {
      let content = "Not done, because an earlier action in this turn failed.";
      let error = failed;
      if (!failed) {
        try {
          const call = parseCall(block.name, block.input);
          if (typeof call === "string") throw new Error(call);
          content = await this.#run(call, refs);
        } catch (reason) {
          this.#options.signal?.throwIfAborted();
          error = failed = true;
          const message = reason instanceof Error ? reason.message.split("\n")[0] : String(reason);
          this.log.push(`Failed: ${message}`);
          content = `${message}\n\n${await this.#look().catch(() => "")}`;
        }
      }
      results.push({ type: "tool_result", tool_use_id: block.id, content, is_error: error });
    }
    return results;
  }

  async #run(call: ToolCall, refs: Session["refs"]): Promise<string> {
    if (call.name === "start_over") {
      this.log.push("Start over");
      return this.startOver();
    }
    if (call.name === "report_bug") {
      const answer = await this.#report(call.input);
      this.log.push(`Report "${call.input.title}". ${answer}`);
      return answer;
    }
    const step = this.#toStep(call, refs);
    this.log.push(describeStep(step));
    await this.#session!.do(step);
    return this.#look();
  }

  #toStep(
    call: Exclude<ToolCall, { name: "start_over" | "report_bug" }>,
    refs: Session["refs"],
  ): Step {
    if (call.name === "open_page") {
      const target = pathOf(call.input.path, this.#origin);
      if (!target) throw new Error("You can only open pages of this site.");
      return { type: "visit", path: target };
    }
    const target = refs[call.input.ref - 1];
    if (!target) throw new Error(`There is no [${call.input.ref}] on the page.`);
    switch (call.name) {
      case "click":
        return { type: call.input.double ? "double-click" : "click", ...target };
      case "fill":
        return { type: "fill", ...target, value: call.input.value };
      case "choose":
        return { type: "select", ...target, value: call.input.option };
    }
  }

  /** Accepts a report only if its claims can be checked and happen again. */
  async #report(input: ReportInput): Promise<string> {
    const reject = (reason: string) => {
      this.rejected += 1;
      return `Not accepted: ${reason}. Correct the report, or drop it if you were mistaken.`;
    };
    const evidence = input.evidence.filter((item) => flatten(item));
    const absent = input.absent.filter((item) => flatten(item));
    if (evidence.length === 0) return reject("it needs evidence from the current page");
    const quote = input.quote.trim();
    if (quote && !flatten(this.#seen).includes(flatten(quote))) {
      return reject("the quote isn't text you were shown on this site");
    }

    const id = `F-${(this.#options.known?.length ?? 0) + this.findings.length + 1}`;
    const { outDir, signal } = this.#options;
    const screenshot = outDir ? `${id}.png` : undefined;
    const steps = [...this.#session!.steps];
    const replays = await Promise.all(
      Array.from({ length: REPLAYS }, (_, attempt) => {
        const file = outDir && attempt === 0 ? path.join(outDir, `${id}.png`) : undefined;
        return replay(this.#browser, this.#origin, steps, { evidence, absent }, file);
      }),
    );
    signal?.throwIfAborted();
    const reproduced = replays.filter(({ mismatch }) => mismatch === undefined).length;
    const mismatch = replays[0].mismatch;
    if (reproduced === 0) return reject(`repeating your steps in a new browser, ${mismatch}`);

    const lastVisit = steps.findLast((step) => step.type === "visit");
    const finding: Finding = {
      id,
      kind: "wrong-behavior",
      target: input.title,
      message: input.title,
      page: lastVisit?.path ?? "/",
      steps,
      instructions: steps.map(describeStep),
      reproduced,
      attempts: REPLAYS,
      status: reproduced === REPLAYS ? "confirmed" : "flaky",
      judgment: {
        expected: input.expected,
        actual: input.actual,
        basis: input.basis,
        ...(quote && { quote }),
        evidence,
        absent,
      },
      screenshot,
    };
    this.findings.push(finding);
    await this.#options.onFinding?.(finding);
    return `Accepted: seen again in ${reproduced} of ${REPLAYS} replays. Carry on testing other things.`;
  }

  async close() {
    await this.#session?.close();
  }
}

/** Turns an API failure into something the person running Sentinel can act on. */
function explain(error: InstanceType<typeof Anthropic.AnthropicError>): string {
  if (error instanceof Anthropic.CredentialsError) {
    return "No Claude API credentials found. Run `ant auth login` or set ANTHROPIC_API_KEY.";
  }
  if (error instanceof Anthropic.AuthenticationError) return "The Claude API key isn't valid.";
  if (error instanceof Anthropic.PermissionDeniedError) {
    return "This Claude API key isn't allowed to use this model.";
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "The Claude API rate limit was reached. Try again in a few minutes.";
  }
  if (error instanceof Anthropic.APIConnectionError) return "Couldn't reach the Claude API.";
  if (error instanceof Anthropic.NotFoundError) return "The Claude API doesn't know this model.";
  return `The Claude API returned an error: ${error.message}`;
}

/** Fails early, and free of charge, if the credentials or the model won't work. */
export async function checkAccess(model: string, client = new Anthropic()) {
  try {
    await client.models.retrieve(model);
  } catch (error) {
    throw error instanceof Anthropic.AnthropicError ? new Error(explain(error)) : error;
  }
}

/**
 * Lets Claude explore a running app and report behaviour that is wrong without raising
 * an error. Page text is sent to the Claude API.
 *
 * Problems with the API end the exploration but keep what was found. Check `stats.stopped`.
 */
export async function explore(options: ExploreOptions): Promise<ExploreResult> {
  const { budgetUsd, model = DEFAULT_MODEL, maxTurns = 100, signal, onProgress } = options;
  const client = options.client ?? new Anthropic();
  const budget = new Budget(budgetUsd, model);
  let turns = 0;
  let summary = "";
  let stopped: StopReason = "turn-limit";
  let failure: string | undefined;

  signal?.throwIfAborted();
  const browser = await launchBrowser();
  const stop = () => void browser.close();
  signal?.addEventListener("abort", stop, { once: true });
  const explorer = new Explorer(browser, options);
  try {
    const page = await explorer.startOver();
    const opening = openingMessage(options.paths ?? [], options.known ?? [], page);
    // Only ever appended to. Editing history would break caching and the model's reasoning.
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: opening }];
    let newChars = SYSTEM.length + JSON.stringify(tools).length + opening.length;
    let schemaRetries = 0;
    let warned = false;

    while (turns < maxTurns) {
      const maxTokens = Math.min(MAX_OUTPUT, budget.affordableOutput(newChars));
      if (maxTokens < MIN_OUTPUT) {
        stopped = "budget";
        break;
      }
      const response = await client.beta.messages.create(
        {
          model,
          max_tokens: maxTokens,
          system: SYSTEM,
          tools,
          messages,
          output_config: { effort: "medium" },
          cache_control: { type: "ephemeral" },
          // If a safety check declines a request, another model answers it instead.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal },
      );
      turns += 1;
      budget.record(response.model, response.usage);

      if (response.stop_reason === "end_turn") {
        summary = response.content
          .flatMap((block) => (block.type === "text" ? block.text : []))
          .join("\n");
        stopped = "finished";
        break;
      }
      if (response.stop_reason === "refusal") {
        stopped = "refused";
        break;
      }
      // Nothing from this response may be used, but asking again can work.
      if (
        response.stop_reason === "schema_enforcement_failed" &&
        schemaRetries++ < MAX_SCHEMA_RETRIES
      ) {
        continue;
      }
      if (response.stop_reason !== "tool_use") {
        const outOfMoney = response.stop_reason === "max_tokens" && maxTokens < MAX_OUTPUT;
        stopped = outOfMoney ? "budget" : "error";
        if (!outOfMoney) failure = `Claude stopped early (${response.stop_reason}).`;
        break;
      }
      schemaRetries = 0;

      const calls = response.content.filter((block) => block.type === "tool_use");
      const results = await explorer.runAll(calls);
      signal?.throwIfAborted();
      const content: Anthropic.Beta.BetaContentBlockParam[] = [...results];
      if (!warned && budget.usedShare > WRAP_UP_AT) {
        warned = true;
        content.push({ type: "text", text: WRAP_UP });
      }
      messages.push({ role: "assistant", content: response.content }, { role: "user", content });
      newChars = JSON.stringify(content).length;
      if (turns % 5 === 0) {
        onProgress?.(
          `AI explorer: ${turns} turns, ${explorer.findings.length} found, $${budget.totals.costUsd.toFixed(2)} of $${budgetUsd.toFixed(2)}`,
        );
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof Anthropic.AnthropicError)) throw error;
    stopped = "error";
    failure = explain(error);
  } finally {
    signal?.removeEventListener("abort", stop);
    await explorer.close().catch(() => {});
    await browser.close();
  }

  return {
    findings: explorer.findings,
    summary,
    log: explorer.log,
    stats: {
      ...budget.totals,
      model,
      budgetUsd,
      turns,
      rejected: explorer.rejected,
      stopped,
      ...(failure && { error: failure }),
    },
  };
}

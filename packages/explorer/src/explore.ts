import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import {
  Budget,
  DEFAULT_MODEL,
  runAgent,
  type StopReason,
  type ToolUse,
  type Totals,
} from "@sentinel/agent";
import type { Browser } from "playwright";
import { describeStep, type Finding, type Step } from "@sentinel/crawler";
import { launchBrowser, pathOf } from "@sentinel/crawler/browser";
import { flatten } from "./page-text.ts";
import { openingMessage, SYSTEM, WRAP_UP } from "./prompt.ts";
import { replay, Session } from "./session.ts";
import { parseCall, tools, type ToolCall } from "./tools.ts";

const REPLAYS = 3;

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
  #refs: Session["refs"] = [];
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

  /** Reference numbers belong to the page the model saw when it wrote its calls. */
  startTurn() {
    this.#refs = this.#session!.refs;
  }

  async run({ name, input }: ToolUse): Promise<string> {
    try {
      const call = parseCall(name, input);
      if (typeof call === "string") throw new Error(call);
      return await this.#run(call);
    } catch (error) {
      this.#options.signal?.throwIfAborted();
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      this.log.push(`Failed: ${message}`);
      throw new Error(`${message}\n\n${await this.#look().catch(() => "")}`);
    }
  }

  async #run(call: ToolCall): Promise<string> {
    if (call.name === "start_over") {
      this.log.push("Start over");
      return this.startOver();
    }
    if (call.name === "report_bug") {
      const answer = await this.#report(call.input);
      this.log.push(`Report "${call.input.title}". ${answer}`);
      return answer;
    }
    const step = this.#toStep(call);
    this.log.push(describeStep(step));
    await this.#session!.do(step);
    return this.#look();
  }

  #toStep(call: Exclude<ToolCall, { name: "start_over" | "report_bug" }>): Step {
    if (call.name === "open_page") {
      const target = pathOf(call.input.path, this.#origin);
      if (!target) throw new Error("You can only open pages of this site.");
      return { type: "visit", path: target };
    }
    const target = this.#refs[call.input.ref - 1];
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

/**
 * Lets Claude explore a running app and report behaviour that is wrong without raising
 * an error. Page text is sent to the Claude API.
 *
 * Problems with the API end the exploration but keep what was found. Check `stats.stopped`.
 */
export async function explore(options: ExploreOptions): Promise<ExploreResult> {
  const { budgetUsd, model = DEFAULT_MODEL, maxTurns = 100, signal, onProgress } = options;
  const budget = new Budget(budgetUsd, model);

  signal?.throwIfAborted();
  const browser = await launchBrowser();
  const stop = () => void browser.close();
  signal?.addEventListener("abort", stop, { once: true });
  const explorer = new Explorer(browser, options);
  try {
    const page = await explorer.startOver();
    const { text, ...result } = await runAgent({
      client: options.client ?? new Anthropic(),
      model,
      budget,
      system: SYSTEM,
      tools,
      opening: openingMessage(options.paths ?? [], options.known ?? [], page),
      wrapUp: WRAP_UP,
      maxTurns,
      signal,
      onTurnStart: () => explorer.startTurn(),
      runTool: (call) => explorer.run(call),
      onTurnEnd: (turns) => {
        if (turns % 5 !== 0) return;
        onProgress?.(
          `AI explorer: ${turns} turns, ${explorer.findings.length} found, $${budget.totals.costUsd.toFixed(2)} of $${budgetUsd.toFixed(2)}`,
        );
      },
    });
    return {
      findings: explorer.findings,
      summary: text,
      log: explorer.log,
      stats: { ...budget.totals, ...result, model, budgetUsd, rejected: explorer.rejected },
    };
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
    await explorer.close().catch(() => {});
    await browser.close();
  }
}

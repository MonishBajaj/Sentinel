import type { Browser, BrowserContext, Page } from "playwright";
import { monitor, type Judgment, type Step } from "@sentinel/crawler";
import { openContext, pathOf, perform } from "@sentinel/crawler/browser";
import { findMismatch, readPageText, type Ref } from "./page-text.ts";

const MAX_TEXT = 12_000;

/** One visitor's browser, which remembers every step so that it can be replayed. */
export class Session {
  steps: Step[] = [];
  refs: Ref[] = [];
  readonly #context: BrowserContext;
  readonly #page: Page;
  readonly #origin: string;
  readonly #monitor: ReturnType<typeof monitor>;
  #requests: string[] = [];

  private constructor(context: BrowserContext, page: Page, origin: string) {
    this.#context = context;
    this.#page = page;
    this.#origin = origin;
    this.#monitor = monitor(page, origin);
    page.on("response", (response) => {
      const method = response.request().method();
      const path = pathOf(response.url(), origin);
      if (method !== "GET" && path) {
        this.#requests.push(`${method} ${path} returned ${response.status()}`);
      }
    });
  }

  static async open(browser: Browser, origin: string): Promise<Session> {
    const context = await openContext(browser, origin);
    return new Session(context, await context.newPage(), origin);
  }

  /** Does a step and remembers it. Throws if the step can't be done. */
  async do(step: Step) {
    this.#requests = [];
    this.#monitor.signals.length = 0;
    if ("selector" in step) {
      // The page may have changed since the explorer last looked at it.
      const element = this.#page.locator(step.selector);
      const label = (await element.count())
        ? await element.first().evaluate((node) => window.__sentinel.labelOf(node))
        : undefined;
      if (label !== step.label) throw new Error(`"${step.label}" isn't there any more`);
    }
    await perform(this.#page, step, this.#origin);
    await this.#monitor.settle();
    this.steps.push(step);
  }

  /** Describes the page, plus what the last step sent and what went wrong. */
  async look(): Promise<string> {
    const { text, refs } = await readPageText(this.#page);
    this.refs = refs;
    const extra = [
      `Page: ${pathOf(this.#page.url(), this.#origin) ?? this.#page.url()}`,
      ...this.#requests.map((request) => `Request: ${request}`),
      ...this.#monitor.signals.map((signal) => `Error: ${signal.message.split("\n")[0]}`),
    ];
    const cut = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n(page cut short)` : text;
    return `${extra.join("\n")}\n\n${cut}`;
  }

  /** The page exactly as a Playwright text assertion sees it. */
  async visibleText(): Promise<string> {
    const text = await this.#page.locator("body").innerText();
    return text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  }

  get page(): Page {
    return this.#page;
  }

  async screenshot(file: string) {
    await this.#page.screenshot({ path: file }).catch(() => {});
  }

  close(): Promise<void> {
    return this.#context.close();
  }
}

export interface Replay {
  /** Undefined if the page shows the evidence. */
  mismatch: string | undefined;
  /** False if a step couldn't be done, so the page never got that far. */
  completed: boolean;
}

/** Repeats steps in a clean browser and checks whether the evidence shows up again. */
export async function replay(
  browser: Browser,
  origin: string,
  steps: Step[],
  judgment: Pick<Judgment, "evidence" | "absent">,
  screenshot?: string,
): Promise<Replay> {
  const session = await Session.open(browser, origin);
  try {
    for (const step of steps) await session.do(step);
    const text = await session.look();
    if (screenshot) await session.screenshot(screenshot);
    return { mismatch: findMismatch(text, judgment), completed: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { mismatch: `a step failed: ${reason}`, completed: false };
  } finally {
    await session.close();
  }
}

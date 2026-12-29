import type { Page } from "playwright";
import type { Finding } from "@sentinel/crawler";
import { launchBrowser } from "@sentinel/crawler/browser";
import { Session } from "@sentinel/explorer";
import type { Target, TestStep } from "./spec.ts";

export interface Observation {
  steps: TestStep[];
  /** Every control and message on the last page. */
  page: string;
  /** The last page as a text assertion sees it. */
  visibleText: string;
}

/**
 * Finds the element by role and name, as Playwright recommends, because that survives
 * layout changes. Keeps the CSS path if role and name don't lead to the same element.
 */
async function nameElement(page: Page, selector: string): Promise<Target> {
  const element = page.locator(selector);
  const snapshot = await element.ariaSnapshot();
  const match = /^- (\w+) ("(?:[^"\\]|\\.)*")/.exec(snapshot);
  if (!match) return { selector };
  const [, role, quoted] = match;
  const name: string = JSON.parse(quoted);
  const found = page.getByRole(role as Parameters<Page["getByRole"]>[0], { name, exact: true });
  if ((await found.count()) !== 1) return { selector };
  const handle = await element.elementHandle();
  const same = await found.evaluate((node, other) => node === other, handle);
  return same ? { role, name } : { selector };
}

/** Repeats a finding's steps and describes where they end. */
export async function observe(
  url: string,
  finding: Finding,
  signal?: AbortSignal,
): Promise<Observation> {
  signal?.throwIfAborted();
  const browser = await launchBrowser();
  const stop = () => void browser.close();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const session = await Session.open(browser, new URL(url).origin);
    const steps: TestStep[] = [];
    for (const step of finding.steps) {
      const element =
        "selector" in step
          ? await nameElement(session.page, step.selector).catch(() => undefined)
          : undefined;
      steps.push(element ? { ...step, element } : step);
      await session.do(step);
    }
    return { steps, page: await session.look(), visibleText: await session.visibleText() };
  } finally {
    signal?.removeEventListener("abort", stop);
    await browser.close();
  }
}

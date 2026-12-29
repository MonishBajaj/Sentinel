import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { installDomHelpers } from "./dom-helpers.ts";
import type { Step } from "./types.ts";

const STEP_TIMEOUT_MS = 5_000;

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

export function pathOf(url: string, origin: string): string | undefined {
  const parsed = URL.parse(url, origin);
  return parsed?.origin === origin ? parsed.pathname + parsed.search : undefined;
}

export function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    // Linux containers and CI often can't use Chromium's own sandbox. Desktops can.
    chromiumSandbox: process.platform !== "linux",
  });
}

/** Opens a clean browser context that can only talk to the site being tested. */
export async function openContext(browser: Browser, origin: string, storageState?: StorageState) {
  const context = await browser.newContext({ storageState, serviceWorkers: "block" });
  context.setDefaultTimeout(STEP_TIMEOUT_MS);
  await context.addInitScript(installDomHelpers);
  await context.route(
    (url) => url.origin !== origin && url.protocol.startsWith("http"),
    (route) => route.abort(),
  );
  await context.routeWebSocket(
    (url) => url.host !== new URL(origin).host,
    (socket) => socket.close(),
  );
  return context;
}

export async function perform(page: Page, step: Step, origin: string) {
  switch (step.type) {
    case "visit":
      await page.goto(origin + step.path, { waitUntil: "load", timeout: 20_000 });
      break;
    case "click":
      await page.locator(step.selector).click();
      break;
    case "double-click":
      await page.locator(step.selector).dblclick();
      break;
    case "fill":
      await page.locator(step.selector).fill(step.value);
      break;
    case "select":
      await page.locator(step.selector).selectOption(step.value);
      break;
  }
}

/** Checks that the app answers at all. Any HTTP response counts, even an error page. */
export async function isReachable(browser: Browser, url: string): Promise<boolean> {
  const context = await openContext(browser, new URL(url).origin);
  try {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "commit", timeout: 20_000 });
    return true;
  } catch {
    return false;
  } finally {
    await context.close();
  }
}

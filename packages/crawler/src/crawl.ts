import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { readPage, type PageModel } from "./page-model.ts";
import { describeStep, planActions } from "./plan.ts";
import { dropEchoes, monitor } from "./signals.ts";
import type { CrawlOptions, CrawlResult, Finding, Signal, Step } from "./types.ts";

const CONCURRENCY = 4;
const REPLAYS = 3;
const MAX_STATES = 4;
/** Shared UI, such as a newsletter form, is tried on this many pages and then skipped. */
const PAGES_PER_ACTION = 2;
const STEP_TIMEOUT_MS = 5_000;

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** What the site remembers about a visitor, such as a cart, and how to get there. */
interface SiteState {
  storage?: StorageState;
  steps: Step[];
}

interface Observation {
  steps: Step[];
  signals: Signal[];
  /** Undefined if the last step couldn't be done or the page crashed. */
  model?: PageModel;
  storage?: StorageState;
  page: string;
}

function pathOf(url: string, origin: string): string | undefined {
  const parsed = URL.parse(url, origin);
  return parsed?.origin === origin ? parsed.pathname + parsed.search : undefined;
}

function storageKeys(storage: StorageState): string {
  const cookies = storage.cookies.map((cookie) => `cookie:${cookie.name}`);
  const local = storage.origins.flatMap((entry) =>
    entry.localStorage.map((item) => `local:${item.name}`),
  );
  return [...cookies, ...local].sort().join("|");
}

async function mapInParallel<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}

/** Opens a clean browser context that can only talk to the site being tested. */
async function openContext(browser: Browser, origin: string, storageState?: StorageState) {
  const context = await browser.newContext({ storageState, serviceWorkers: "block" });
  context.setDefaultTimeout(STEP_TIMEOUT_MS);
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

async function perform(page: Page, step: Step, origin: string) {
  switch (step.type) {
    case "visit":
      await page.goto(origin + step.path, { waitUntil: "load", timeout: 20_000 });
      break;
    case "click":
      await page.locator(step.selector).click();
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
async function isReachable(browser: Browser, url: string): Promise<boolean> {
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

/** Runs steps in a fresh context and reports everything that went wrong. */
async function observe(
  browser: Browser,
  origin: string,
  steps: Step[],
  from: SiteState = { steps: [] },
  screenshot?: string,
): Promise<Observation> {
  const context = await openContext(browser, origin, from.storage);
  try {
    const page = await context.newPage();
    const { signals, settle } = monitor(page, origin);
    let model: PageModel | undefined;
    let storage: StorageState | undefined;
    try {
      for (const step of steps) {
        await perform(page, step, origin);
        await settle();
      }
      model = await readPage(page);
      storage = await context.storageState();
    } catch {
      // A step can become impossible, for example after a crash. Keep what was recorded.
    }
    if (screenshot) await page.screenshot({ path: screenshot }).catch(() => {});
    return {
      steps: [...from.steps, ...steps],
      signals: dropEchoes(signals),
      model,
      storage,
      page: pathOf(page.url(), origin) ?? page.url(),
    };
  } finally {
    await context.close();
  }
}

function keyOf(signal: Signal): string {
  return `${signal.kind}|${signal.target}`;
}

/** Creates the directory and removes screenshots left by an earlier crawl. */
async function prepareOutput(outDir: string) {
  await mkdir(outDir, { recursive: true });
  const old = (await readdir(outDir)).filter((name) => /^F-\d+\.png$/.test(name));
  await Promise.all(old.map((name) => rm(path.join(outDir, name))));
}

/** Replays a problem from a clean browser to tell real bugs from flaky ones. */
async function confirm(
  browser: Browser,
  origin: string,
  id: string,
  signal: Signal,
  observation: Observation,
  outDir?: string,
): Promise<Finding> {
  let reproduced = 0;
  const screenshot = outDir ? `${id}.png` : undefined;
  for (let attempt = 0; attempt < REPLAYS; attempt += 1) {
    const file = outDir && attempt === 0 ? path.join(outDir, `${id}.png`) : undefined;
    const replay = await observe(browser, origin, observation.steps, undefined, file);
    if (replay.signals.some((candidate) => keyOf(candidate) === keyOf(signal))) reproduced += 1;
  }
  return {
    id,
    ...signal,
    page: observation.page,
    steps: observation.steps,
    instructions: observation.steps.map(describeStep),
    reproduced,
    attempts: REPLAYS,
    status: reproduced === REPLAYS ? "confirmed" : "flaky",
    screenshot,
  };
}

/**
 * Explores a site like a careful but unimaginative user: open every page, press every
 * button, try awkward input, and record anything that is clearly broken.
 *
 * It clicks and submits whatever it finds, so only point it at a site you can reset.
 */
export async function crawl(options: CrawlOptions): Promise<CrawlResult> {
  const { maxPages = 60, maxActions = 300, outDir, signal, onProgress, onFinding } = options;
  const origin = new URL(options.url).origin;
  const started = performance.now();
  if (outDir) await prepareOutput(outDir);

  const found = new Map<string, { signal: Signal; observation: Observation }>();
  const knownPaths = new Set<string>([pathOf(options.url, origin) ?? "/"]);
  const states: SiteState[] = [{ steps: [] }];
  const seenStorage = new Set([""]);
  let actionCount = 0;
  let truncated = false;

  const learn = (observation: Observation) => {
    for (const signal of observation.signals) {
      const known = found.get(keyOf(signal));
      // Keep the shortest way to trigger each problem.
      if (!known || observation.steps.length < known.observation.steps.length) {
        found.set(keyOf(signal), { signal, observation });
      }
    }
    for (const candidate of [...(observation.model?.links ?? []), observation.page]) {
      const pathname = pathOf(candidate, origin);
      if (!pathname || knownPaths.has(pathname)) continue;
      if (knownPaths.size < maxPages) knownPaths.add(pathname);
      else truncated = true;
    }
    if (observation.storage) {
      const keys = storageKeys(observation.storage);
      if (!seenStorage.has(keys)) {
        seenStorage.add(keys);
        if (states.length < MAX_STATES) {
          states.push({ storage: observation.storage, steps: observation.steps });
        } else {
          truncated = true;
        }
      }
    }
  };

  signal?.throwIfAborted();
  const browser = await chromium.launch({
    // Linux containers and CI often can't use Chromium's own sandbox. Desktops can.
    chromiumSandbox: process.platform !== "linux",
  });
  // Closing the browser makes every pending step fail at once.
  const stop = () => void browser.close();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    // Without this, an app that isn't running would look like one with no problems.
    if (!(await isReachable(browser, options.url))) {
      throw new Error(`Couldn't open ${options.url}. Is the app running?`);
    }

    // Results are handled wave by wave and in order, so every crawl takes the same route.
    for (let index = 0; index < states.length; index += 1) {
      const state = states[index];
      const visited = new Set<string>();
      const tried = new Map<string, number>();

      for (;;) {
        signal?.throwIfAborted();
        const paths = [...knownPaths].filter((pathname) => !visited.has(pathname));
        if (paths.length === 0) break;
        paths.forEach((pathname) => visited.add(pathname));

        const visits = await mapInParallel(paths, (pathname) =>
          observe(browser, origin, [{ type: "visit", path: pathname }], state),
        );
        visits.forEach(learn);

        const queue: Step[][] = [];
        visits.forEach((visit, position) => {
          if (!visit.model) return;
          for (const action of planActions(visit.model)) {
            const count = tried.get(action.key) ?? 0;
            if (count >= PAGES_PER_ACTION) continue;
            if (actionCount >= maxActions) {
              truncated = true;
              return;
            }
            tried.set(action.key, count + 1);
            actionCount += 1;
            queue.push([{ type: "visit", path: paths[position] }, ...action.steps]);
          }
        });
        const outcomes = await mapInParallel(queue, (steps) =>
          observe(browser, origin, steps, state),
        );
        outcomes.forEach(learn);
        onProgress?.(
          `${knownPaths.size} pages, ${actionCount} actions, ${found.size} possible problems`,
        );
      }
    }

    const candidates = [...found.values()];
    if (candidates.length > 0) onProgress?.(`Replaying ${candidates.length} possible problems`);
    const findings = await mapInParallel(
      candidates.map((candidate, index) => ({ ...candidate, id: `F-${index + 1}` })),
      async (candidate) => {
        const { id, observation } = candidate;
        const finding = await confirm(browser, origin, id, candidate.signal, observation, outDir);
        // A cancelled replay fails too, which would make a real bug look flaky.
        signal?.throwIfAborted();
        await onFinding?.(finding);
        return finding;
      },
    );
    signal?.throwIfAborted();
    if (!(await isReachable(browser, options.url))) {
      throw new Error("The app stopped responding during the crawl.");
    }
    return {
      url: options.url,
      findings,
      stats: {
        pages: knownPaths.size,
        actions: actionCount,
        states: states.length,
        durationMs: Math.round(performance.now() - started),
      },
      truncated,
    };
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
    await browser.close();
  }
}

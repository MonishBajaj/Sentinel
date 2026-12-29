import type { Page, Request } from "playwright";
import type { Signal } from "./types.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Removes details that change between runs, so the same problem always looks the same. */
export function normalize(text: string, origin: string): string {
  return text.replaceAll(origin, "").replace(UUID, ":id").slice(0, 500);
}

/** Frameworks often log an exception as well as throwing it. Keep only the exception. */
export function dropEchoes(signals: Signal[]): Signal[] {
  const thrown = signals.filter((signal) => signal.kind === "uncaught-exception");
  return signals.filter(
    (signal) =>
      signal.kind !== "console-error" ||
      !thrown.some((error) => signal.message.includes(error.message)),
  );
}

export interface Monitor {
  signals: Signal[];
  /** Resolves once the page has been quiet for a moment, or after a few seconds. */
  settle: () => Promise<void>;
}

const QUIET_MS = 150;
const MAX_WAIT_MS = 5_000;

/** Starts recording problems on a page. Call it before the first navigation. */
export function monitor(page: Page, origin: string): Monitor {
  const signals: Signal[] = [];
  const active = new Set<unknown>();
  // Browser errors on a page that failed to render are symptoms of that failure.
  let pageFailed = false;
  let lastActivity = performance.now();
  const touch = () => (lastActivity = performance.now());

  page.on("request", (request) => {
    active.add(request);
    touch();
  });
  const finish = (request: Request) => {
    active.delete(request);
    touch();
  };
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);

  page.on("pageerror", (error) => {
    touch();
    if (pageFailed) return;
    signals.push({
      kind: "uncaught-exception",
      target: normalize(error.message, origin),
      message: error.message.slice(0, 2_000),
      stack: error.stack?.replaceAll(origin, "").slice(0, 4_000),
    });
  });

  page.on("response", (response) => {
    const status = response.status();
    const request = response.request();
    const url = new URL(response.url());
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      pageFailed = status >= 500;
    }
    if (status < 400 || url.origin !== origin) return;

    const target = normalize(`${request.method()} ${url.pathname}`, origin);
    const message = `${request.method()} ${url.pathname} returned ${status}`;
    if (status >= 500) {
      signals.push({ kind: "http-5xx", target, message });
    } else if (request.isNavigationRequest()) {
      if (status === 404) signals.push({ kind: "broken-link", target, message });
    } else if (!["fetch", "xhr"].includes(request.resourceType())) {
      // An API may answer bad input with a 4xx. A missing image or script is a defect.
      signals.push({ kind: "console-error", target, message });
    }
  });

  page.on("console", (entry) => {
    // Failed requests are recorded above, with more detail.
    if (
      pageFailed ||
      entry.type() !== "error" ||
      entry.text().startsWith("Failed to load resource")
    )
      return;
    signals.push({
      kind: "console-error",
      target: normalize(entry.text(), origin),
      message: entry.text().slice(0, 2_000),
    });
  });

  const settle = async () => {
    touch();
    const deadline = performance.now() + MAX_WAIT_MS;
    while (performance.now() < deadline) {
      if (active.size === 0 && performance.now() - lastActivity >= QUIET_MS) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  return { signals, settle };
}

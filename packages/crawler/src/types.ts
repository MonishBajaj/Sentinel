export type FindingKind = "uncaught-exception" | "http-5xx" | "console-error" | "broken-link";

/** One replayable browser step. A list of them reproduces a finding from a clean browser. */
export type Step =
  | { type: "visit"; path: string }
  | { type: "click"; selector: string; label: string }
  | { type: "fill"; selector: string; label: string; value: string }
  | { type: "select"; selector: string; label: string; value: string };

export interface Signal {
  kind: FindingKind;
  /** What broke, without details that change between runs. Used to spot duplicates. */
  target: string;
  message: string;
  stack?: string;
}

export interface Finding extends Signal {
  id: string;
  /** Path of the page where it happened. */
  page: string;
  steps: Step[];
  /** The same steps in plain words. */
  instructions: string[];
  /** How many of the replays showed it again. */
  reproduced: number;
  attempts: number;
  status: "confirmed" | "flaky";
  /** File name inside the output directory. */
  screenshot?: string;
}

export interface CrawlOptions {
  url: string;
  maxPages?: number;
  maxActions?: number;
  /** Directory for screenshots. */
  outDir?: string;
  /** Stops the crawl and makes it reject. */
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  /** Called as soon as each finding has been replayed. */
  onFinding?: (finding: Finding) => void | Promise<void>;
}

export interface CrawlResult {
  url: string;
  findings: Finding[];
  stats: { pages: number; actions: number; states: number; durationMs: number };
  /** True if a limit stopped the crawl before everything was explored. */
  truncated: boolean;
}

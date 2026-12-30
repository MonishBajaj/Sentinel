/** What a fix went through before anyone gets to see it. */
export interface Proof {
  /** Runs of the reproduction test: all failed without the fix, and all passed with it. */
  runs: number;
  /** The app's own tests, with the fix. Missing if it has none or doesn't report them. */
  tests?: { passed: number; total: number };
  /** The crawl of the fixed app, which found no new problems. */
  crawl: { pages: number; actions: number };
}

export type Fix = {
  costUsd: number;
  turns: number;
  /** How many fixes were tried on a copy of the app. */
  attempts: number;
} & (
  | {
      status: "verified";
      summary: string;
      explanation: string;
      /** For `git apply` at the root of the repository. */
      patch: string;
      /** Changed files, relative to the repository. */
      files: string[];
      /** Git's hash of each file as it was before, to tell whether it's still the same. */
      originals?: Record<string, string>;
      proof: Proof;
    }
  /** Fixes that didn't pass are never handed out, only the reason. */
  | { status: "none"; reason: string }
);

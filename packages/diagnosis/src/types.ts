export interface CodeLocation {
  file: string;
  startLine: number;
  endLine: number;
  code: string;
}

export interface ReproductionTest {
  name: string;
  /** A complete Playwright test file. */
  source: string;
  /** Lines of the file that hold a check. */
  checkLines: number[];
  /** What the test says while the problem is there. */
  failure: string;
  /** How many of the runs failed on a check. Always all of them. */
  runs: number;
}

export type Diagnosis = { costUsd: number; turns: number } & (
  | {
      status: "explained";
      summary: string;
      explanation: string;
      /** Most important first. */
      causes: CodeLocation[];
      test: ReproductionTest;
    }
  | { status: "unexplained"; reason: string }
);

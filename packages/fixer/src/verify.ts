import { crawl, happensOn, type Finding } from "@sentinel/crawler";
import { runSpec, type ReproductionTest } from "@sentinel/diagnosis";
import { AppError, serveApp, type ServedApp, type StepResult } from "@sentinel/sandbox";
import type { Change } from "./edits.ts";
import type { Proof } from "./types.ts";

const MAX_OUTPUT = 3_000;

export interface Target {
  /** Folder that holds pnpm-lock.yaml. */
  repoDir: string;
  /** App folder, relative to `repoDir`. */
  appPath: string;
  caFile?: string;
  signal?: AbortSignal;
}

/** The fix is at fault. The message is for the model. */
export class Rejection extends Error {}

const keyOf = ({ kind, target }: Finding) => `${kind}|${target}`;
const testStep = (steps: StepResult[]) => steps.find(({ name }) => name === "test");

/** Compares the app's own tests with and without the fix. Tests that failed before may still fail. */
export function compareTests(before?: StepResult, after?: StepResult): Proof["tests"] {
  if (!before || before.status === "skipped") return undefined;
  if (before.tests) {
    if (!after?.tests) throw new Rejection("With this fix, the app's tests don't finish.");
    const known = new Set(before.tests.failures.map(({ file, name }) => `${file}|${name}`));
    const broken = after.tests.failures.filter(({ file, name }) => !known.has(`${file}|${name}`));
    if (broken.length > 0 || after.tests.failed > before.tests.failed) {
      const list = broken.map(({ file, name, message }) => `${file}: ${name}\n${message}`);
      throw new Rejection(
        `This fix breaks tests that the app already has:\n${list.join("\n\n").slice(0, MAX_OUTPUT)}`,
      );
    }
    if (after.tests.total < before.tests.total) {
      throw new Rejection("With this fix, some of the app's tests no longer run.");
    }
    return { passed: after.tests.passed, total: after.tests.total };
  }
  if (before.status === "passed" && after?.status !== "passed") {
    throw new Rejection(
      `This fix breaks the app's own tests:\n${after?.output.slice(-MAX_OUTPUT) ?? ""}`,
    );
  }
  return undefined;
}

/**
 * Judges fixes. Every fix gets its own new sandbox, and is compared with an unchanged copy
 * of the app that was started in the same way. So a test can't start to pass only because
 * the copy is new and nothing was clicked in it yet.
 */
export class Workshop {
  readonly #target: Target;
  readonly #control: ServedApp;
  readonly #known: Set<string>;

  private constructor(target: Target, control: ServedApp, findings: Finding[]) {
    this.#target = target;
    this.#control = control;
    this.#known = new Set(findings.map(keyOf));
  }

  /** `findings` are the problems the app is already known to have. Call `close` when done. */
  static async open(target: Target, findings: Finding[]): Promise<Workshop> {
    return new Workshop(target, await serveApp({ ...target, test: true }), findings);
  }

  close(): Promise<void> {
    return this.#control.close();
  }

  /** Whether the test fails on the unchanged copy. If not, it can't show that a fix works. */
  async reproduces(test: ReproductionTest): Promise<boolean> {
    const attempts = await runSpec(test, this.#control.url, this.#target.signal);
    return attempts.every(({ outcome }) => outcome === "failed");
  }

  /** Throws a `Rejection` if the fix isn't good enough. */
  async verify(changes: Change[], finding: Finding, test: ReproductionTest): Promise<Proof> {
    const files = Object.fromEntries(changes.map(({ file, after }) => [file, after]));
    let app: ServedApp;
    try {
      app = await serveApp({ ...this.#target, files, test: true });
    } catch (error) {
      // Fixes can't change dependencies, so a failed install isn't their fault.
      if (!(error instanceof AppError) || error.step === "install") throw error;
      throw new Rejection(`The app doesn't run with this fix. ${error.message.slice(-MAX_OUTPUT)}`);
    }
    try {
      const attempts = await runSpec(test, app.url, this.#target.signal);
      const failed = attempts.filter((attempt) => attempt.outcome !== "passed");
      if (failed.length > 0) {
        throw new Rejection(
          `The test still fails in ${failed.length} of ${attempts.length} runs:\n${failed[0].message}`,
        );
      }
      const tests = compareTests(testStep(this.#control.steps), testStep(app.steps));
      const { pages, actions } = await this.#crawl(app.url, finding);
      return { runs: attempts.length, tests, crawl: { pages, actions } };
    } finally {
      await app.close();
    }
  }

  async #crawl(url: string, fixed: Finding) {
    const { signal } = this.#target;
    const { findings, stats } = await crawl({ url, signal }).catch((error: unknown) => {
      signal?.throwIfAborted();
      const reason = error instanceof Error ? error.message : String(error);
      throw new Rejection(`The app with this fix couldn't be crawled: ${reason}`);
    });
    for (const finding of findings) {
      const described = `${finding.message}\n${finding.instructions.join("\n")}`;
      if (keyOf(finding) === keyOf(fixed)) {
        throw new Rejection(`The problem still happens in another way:\n${described}`);
      }
      if (finding.status !== "confirmed" || this.#known.has(keyOf(finding))) continue;
      // The first crawl may have missed a problem that was there all along.
      if (await happensOn(this.#control.url, finding)) continue;
      throw new Rejection(`This fix causes a new problem:\n${described}`);
    }
    return stats;
  }
}

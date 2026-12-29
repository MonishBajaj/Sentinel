import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Spec } from "./spec.ts";

export const RUNS = 3;
const TEST_TIMEOUT_MS = 30_000;
const TOTAL_TIMEOUT_MS = 120_000;
const MAX_FAILURE = 1_500;

/** The test only gets what a browser needs, so no API key or database address. */
const PASSED_ON = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "TMPDIR",
  "TEMP",
  "XDG_CACHE_HOME",
  "PLAYWRIGHT_BROWSERS_PATH",
];

export type Attempt =
  | { outcome: "passed" }
  /** A check failed, which is what a reproduction should do. */
  | { outcome: "failed"; message: string }
  /** The test never got to its checks. */
  | { outcome: "broken"; message: string };

interface ReportSuite {
  suites?: ReportSuite[];
  specs?: {
    tests: {
      results: {
        status: string;
        errors: { message?: string; location?: { line: number } }[];
      }[];
    }[];
  }[];
}
interface Report extends ReportSuite {
  errors?: { message?: string }[];
}

function config(url: string): string {
  const { origin, host } = new URL(url);
  const settings = {
    testDir: ".",
    timeout: TEST_TIMEOUT_MS,
    repeatEach: RUNS,
    fullyParallel: true,
    workers: RUNS,
    reporter: [["json", { outputFile: "report.json" }]],
    use: {
      baseURL: origin,
      serviceWorkers: "block",
      trace: "off",
      launchOptions: {
        chromiumSandbox: process.platform !== "linux",
        // Port 9 answers nothing, so pages can only reach the app itself. The first rule stops
        // other local addresses from skipping the proxy, and later rules win.
        proxy: { server: "http://127.0.0.1:9", bypass: `<-loopback>,${host}` },
      },
    },
  };
  return `export default ${JSON.stringify(settings, null, 2)};\n`;
}

/** Runs a test several times at once, each in its own browser. */
export async function runSpec(
  { source, checkLines }: Spec,
  url: string,
  signal?: AbortSignal,
): Promise<Attempt[]> {
  const require = createRequire(import.meta.url);
  const packageDir = path.dirname(require.resolve("@playwright/test/package.json"));
  const dir = await mkdtemp(path.join(tmpdir(), "sentinel-test-"));
  try {
    await mkdir(path.join(dir, "node_modules/@playwright"), { recursive: true });
    await symlink(packageDir, path.join(dir, "node_modules/@playwright/test"), "junction");
    await writeFile(path.join(dir, "reproduction.spec.ts"), source);
    await writeFile(path.join(dir, "playwright.config.mjs"), config(url));

    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(packageDir, "cli.js"), "test", "--config=playwright.config.mjs"],
        {
          cwd: dir,
          env: Object.fromEntries(PASSED_ON.map((name) => [name, process.env[name]])),
          signal,
          timeout: TOTAL_TIMEOUT_MS,
        },
      );
      let text = "";
      child.stdout.on("data", (chunk) => (text += chunk));
      child.stderr.on("data", (chunk) => (text += chunk));
      child.on("error", reject);
      child.on("close", () => resolve(text));
    });
    signal?.throwIfAborted();

    const file = await readFile(path.join(dir, "report.json"), "utf8").catch(() => {
      throw new Error(`Playwright couldn't run the test.\n${output.slice(-MAX_FAILURE)}`);
    });
    const report: Report = JSON.parse(file);
    const attempts = collect(report, checkLines);
    if (attempts.length === 0) {
      const reason = report.errors?.map((error) => clean(error.message)).join("\n");
      throw new Error(`Playwright couldn't run the test.\n${reason}`);
    }
    return attempts;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function clean(message = ""): string {
  return stripVTControlCharacters(message).slice(0, MAX_FAILURE);
}

function collect(suite: ReportSuite, checkLines: number[]): Attempt[] {
  const here = (suite.specs ?? []).flatMap((spec) =>
    spec.tests.flatMap((test) =>
      test.results.map(({ status, errors }): Attempt => {
        if (status === "passed") return { outcome: "passed" };
        const atCheck = errors.find(({ location }) => checkLines.includes(location?.line ?? 0));
        const message = clean((atCheck ?? errors[0])?.message ?? status);
        return { outcome: atCheck ? "failed" : "broken", message };
      }),
    ),
  );
  return [...here, ...(suite.suites ?? []).flatMap((child) => collect(child, checkLines))];
}

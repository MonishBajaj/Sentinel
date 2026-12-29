import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

export interface Bug {
  id: string;
  title: string;
  patch: string;
  /** Where the root cause is, relative to the app. */
  file: string;
  /** What the crawler should report. Missing for bugs that raise no error. */
  detect?: { kind: string; target: string };
}

export const benchmarkDir = path.resolve(import.meta.dirname, "..");
export const root = path.resolve(benchmarkDir, "../..");
export const shopDir = path.join(root, "apps/shop");
export const workDir = path.join(root, ".bench");
const servers: ChildProcess[] = [];
/** Builds in pairs, because each build already uses several processor cores. */
const BUILDS_AT_ONCE = 2;

export async function readBugs(): Promise<Bug[]> {
  return JSON.parse(await readFile(path.join(benchmarkDir, "bugs.json"), "utf8"));
}

export function run(command: string, args: string[], cwd: string, env = {}) {
  return new Promise<{ code: number | null; stdout: string; output: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
    let stdout = "";
    let output = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      output += chunk;
    });
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, output }));
  });
}

export async function mustRun(command: string, args: string[], cwd: string, env = {}) {
  const result = await run(command, args, cwd, env);
  if (result.code !== 0) throw new Error(`${command} ${args.join(" ")} failed\n${result.output}`);
}

export function bin(dir: string, ...parts: string[]) {
  return path.join(dir, "node_modules", ...parts);
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("Could not find a free port"));
      });
    });
  });
}

/** Builds the shop in `dir` and serves it. Call `stopShops` when done. */
export async function serveShop(dir: string) {
  await mustRun(process.execPath, [bin(dir, "next/dist/bin/next"), "build"], dir);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const args = [bin(dir, "next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)];
  const server = spawn(process.execPath, args, { cwd: dir, stdio: "ignore" });
  servers.push(server);
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) break;
    const ready = await fetch(url).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return url;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The shop in ${dir} did not start`);
}

export function stopShops() {
  for (const server of servers) server.kill();
}

/** Copies the shop and applies the reference patches of the given bugs. */
export async function createFixedShop(bugs: Bug[], name = "shop-fixed") {
  const dir = path.join(workDir, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });
  await cp(shopDir, dir, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => path.relative(shopDir, source).split(path.sep)[0] !== ".next",
  });
  for (const bug of bugs) {
    // The ceiling stops git from finding the outer repository, so paths resolve from `dir`.
    await mustRun("git", ["apply", path.join(benchmarkDir, bug.patch)], dir, {
      GIT_CEILING_DIRECTORIES: workDir,
    });
  }
  return dir;
}

/** Serves one shop per bug, with only that bug fixed. */
export async function serveSingles(bugs: Bug[]) {
  const waiting = [...bugs];
  const served: { id: string; url: string }[] = [];
  await Promise.all(
    Array.from({ length: BUILDS_AT_ONCE }, async () => {
      for (let bug = waiting.shift(); bug; bug = waiting.shift()) {
        const url = await serveShop(await createFixedShop([bug], `shop-${bug.id}`));
        served.push({ id: bug.id, url });
      }
    }),
  );
  return served;
}

interface Suite {
  suites?: Suite[];
  specs?: {
    title: string;
    tests: { results: { status: string; errors: { message?: string }[] }[] }[];
  }[];
}

interface Outcome {
  passed: boolean;
  message: string;
}

function collect(suite: Suite, outcomes = new Map<string, Outcome>()) {
  for (const spec of suite.specs ?? []) {
    const result = spec.tests[0]?.results.at(-1);
    outcomes.set(spec.title, {
      passed: result?.status === "passed",
      message: result?.errors.map((error) => error.message ?? "").join("\n") ?? "",
    });
  }
  for (const child of suite.suites ?? []) collect(child, outcomes);
  return outcomes;
}

/** Runs the answer key's specs against a running shop. `only` is a pattern for their titles. */
export async function runSpecs(url: string, outputName: string, only?: string) {
  const args = [
    bin(benchmarkDir, "@playwright/test/cli.js"),
    "test",
    "--reporter=json",
    `--output=${path.join(workDir, outputName)}`,
    ...(only ? [`--grep=${only}`] : []),
  ];
  const result = await run(process.execPath, args, benchmarkDir, { SHOP_URL: url });
  try {
    return collect(JSON.parse(result.stdout));
  } catch {
    throw new Error(`Playwright did not return a report\n${result.output}`);
  }
}

/**
 * Proves the answer key is accurate:
 *   1. in the shop as committed, every bug spec fails on its own assertion
 *   2. in a copy with all reference patches applied, every bug spec passes
 *   3. control specs pass in both
 */
import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

interface Bug {
  id: string;
  title: string;
  patch: string;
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

const benchmarkDir = path.resolve(import.meta.dirname, "..");
const root = path.resolve(benchmarkDir, "../..");
const shopDir = path.join(root, "apps/shop");
const workDir = path.join(root, ".bench");
const servers: ChildProcess[] = [];

function run(command: string, args: string[], cwd: string, env = {}) {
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

async function mustRun(command: string, args: string[], cwd: string, env = {}) {
  const result = await run(command, args, cwd, env);
  if (result.code !== 0) throw new Error(`${command} ${args.join(" ")} failed\n${result.output}`);
}

function bin(dir: string, ...parts: string[]) {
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

async function startShop(dir: string) {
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

/** Builds the shop in `dir`, serves it and runs every spec against it. */
async function testShop(dir: string, outputName: string) {
  await mustRun(process.execPath, [bin(dir, "next/dist/bin/next"), "build"], dir);
  const url = await startShop(dir);
  const args = [
    bin(benchmarkDir, "@playwright/test/cli.js"),
    "test",
    "--reporter=json",
    `--output=${path.join(workDir, outputName)}`,
  ];
  const result = await run(process.execPath, args, benchmarkDir, { SHOP_URL: url });
  try {
    return collect(JSON.parse(result.stdout));
  } catch {
    throw new Error(`Playwright did not return a report\n${result.output}`);
  }
}

async function createFixedShop(bugs: Bug[]) {
  const dir = path.join(workDir, "shop-fixed");
  await rm(workDir, { recursive: true, force: true });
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

async function main() {
  const bugs: Bug[] = JSON.parse(await readFile(path.join(benchmarkDir, "bugs.json"), "utf8"));
  const fixedDir = await createFixedShop(bugs);

  console.log("Building and testing the shop with and without its bugs...\n");
  const [buggy, fixed] = await Promise.all([
    testShop(shopDir, "results-buggy"),
    testShop(fixedDir, "results-fixed"),
    mustRun(process.execPath, [bin(fixedDir, "vitest/vitest.mjs"), "run"], fixedDir),
  ]);

  const problems: string[] = [];
  const ids = new Set(bugs.map((bug) => bug.id));

  for (const bug of bugs) {
    const before = buggy.get(bug.id);
    const after = fixed.get(bug.id);
    const reproduced = before?.passed === false && before.message.includes(`${bug.id}:`);
    const repaired = after?.passed === true;
    if (!reproduced) {
      problems.push(`${bug.id} did not fail on its own assertion\n${before?.message ?? "no spec"}`);
    }
    if (!repaired) {
      problems.push(`${bug.id} is not fixed by its patch\n${after?.message ?? "no spec"}`);
    }
    console.log(`${reproduced && repaired ? "ok  " : "FAIL"} ${bug.id}  ${bug.title}`);
  }

  let controls = 0;
  for (const [title, outcome] of buggy) {
    if (title.startsWith("CONTROL")) {
      controls += 1;
      if (!outcome.passed) problems.push(`${title} (with bugs)\n${outcome.message}`);
      const after = fixed.get(title);
      if (!after?.passed) problems.push(`${title} (fixed)\n${after?.message ?? "no result"}`);
    } else if (!ids.has(title)) {
      problems.push(`${title} has a spec but no entry in bugs.json`);
    }
  }
  if (controls === 0) problems.push("No control specs ran");

  if (problems.length > 0) throw new Error(`\n${problems.join("\n\n")}`);
  console.log(`\nAll ${bugs.length} bugs reproduce and are fixed. ${controls} control flows pass.`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  for (const server of servers) server.kill();
}

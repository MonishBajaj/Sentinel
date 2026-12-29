/**
 * Proves the answer key is accurate:
 *   1. in the shop as committed, every bug spec fails on its own assertion
 *   2. in a copy with all reference patches applied, every bug spec passes
 *   3. control specs pass in both
 */
import path from "node:path";
import {
  benchmarkDir,
  bin,
  createFixedShop,
  mustRun,
  readBugs,
  run,
  serveShop,
  shopDir,
  stopShops,
  workDir,
} from "./shops.ts";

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

/** Builds the shop in `dir`, serves it and runs every spec against it. */
async function testShop(dir: string, outputName: string) {
  const url = await serveShop(dir);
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

async function main() {
  const bugs = await readBugs();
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
  stopShops();
}

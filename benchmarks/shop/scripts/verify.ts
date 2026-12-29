/**
 * Proves the answer key is accurate:
 *   1. in the shop as committed, every bug spec fails on its own assertion
 *   2. in a copy with all reference patches applied, every bug spec passes
 *   3. control specs pass in both
 */
import {
  bin,
  createFixedShop,
  mustRun,
  readBugs,
  runSpecs,
  serveShop,
  shopDir,
  stopShops,
} from "./shops.ts";

async function main() {
  const bugs = await readBugs();
  const fixedDir = await createFixedShop(bugs);

  console.log("Building and testing the shop with and without its bugs...\n");
  const [buggy, fixed] = await Promise.all([
    serveShop(shopDir).then((url) => runSpecs(url, "results-buggy")),
    serveShop(fixedDir).then((url) => runSpecs(url, "results-fixed")),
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

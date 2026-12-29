/**
 * Scores the crawler against the answer key:
 *   - in the shop as committed, it must report every bug that raises an error, and nothing else
 *   - in the shop with every bug fixed, it must report nothing
 */
import { crawl, type Finding } from "@sentinel/crawler";
import { createFixedShop, readBugs, serveShop, shopDir, stopShops, type Bug } from "./shops.ts";

// Home, 13 products, cart, checkout and an order. A crawl that gets lost has no false
// alarms either, so the score only counts if the crawler reached all of them.
const SHOP_PAGES = 17;

function matches(bug: Bug, finding: Finding): boolean {
  return bug.detect?.kind === finding.kind && finding.target.includes(bug.detect.target);
}

function summarize(finding: Finding): string {
  return `${finding.kind} (${finding.status}): ${finding.target}`;
}

async function main() {
  const bugs = await readBugs();
  const fixedDir = await createFixedShop(bugs);
  console.log("Building and crawling the shop with and without its bugs...\n");
  const [buggy, fixed] = await Promise.all(
    [shopDir, fixedDir].map(async (dir) => crawl({ url: await serveShop(dir) })),
  );

  const confirmed = buggy.findings.filter((finding) => finding.status === "confirmed");
  const found = bugs.filter((bug) => confirmed.some((finding) => matches(bug, finding)));
  const missed = bugs.filter((bug) => bug.detect && !found.includes(bug));
  const falseAlarms = [
    ...buggy.findings.filter((finding) => !bugs.some((bug) => matches(bug, finding))),
    ...fixed.findings,
  ];

  for (const bug of bugs) {
    const status = found.includes(bug) ? "found" : bug.detect ? "MISSED" : "silent";
    console.log(`${status.padEnd(7)} ${bug.id}  ${bug.title}`);
  }
  console.log(
    `\nFound ${found.length} of ${bugs.length} bugs. ${falseAlarms.length} false alarms.`,
  );
  console.log('Bugs marked "silent" raise no error, so finding them is the AI explorer\'s job.');

  for (const { stats } of [buggy, fixed]) {
    if (stats.pages < SHOP_PAGES) throw new Error(`Only reached ${stats.pages} pages`);
  }
  if (missed.length > 0 || falseAlarms.length > 0) {
    throw new Error(`\nUnexpected result:\n${falseAlarms.map(summarize).join("\n")}`);
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  stopShops();
}

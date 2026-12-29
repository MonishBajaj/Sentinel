/**
 * Scores the AI explorer on the bugs that raise no error.
 *
 * A finding counts if its evidence is still there in the shop as committed and goes away
 * when one bug is fixed. That's decided by replaying it, not by reading its description.
 * It's a false alarm if the evidence is also there in the shop with every bug fixed.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { crawl, type Finding } from "@sentinel/crawler";
import { launchBrowser } from "@sentinel/crawler/browser";
import { checkAccess, explore, readSettings, replay } from "@sentinel/explorer";
import { startFakeClaude } from "@sentinel/explorer/testing";
import { SCRIPT } from "./explore-script.ts";
import {
  createFixedShop,
  readBugs,
  serveShop,
  shopDir,
  stopShops,
  workDir,
  type Bug,
} from "./shops.ts";

const USAGE = `Usage: pnpm bench:explore --budget <usd>
       pnpm bench:explore --check

Explores the shop with and without its bugs, and scores the result.

Options:
  --budget <usd>   The most to spend on each of the two shops
  --check          Follow a script instead of a model. Free, but not a score`;

/** Builds in pairs, because each build already uses several processor cores. */
const BUILDS_AT_ONCE = 2;

type Browser = Awaited<ReturnType<typeof launchBrowser>>;

/** Undefined if the steps can't be followed any more, so a person has to look. */
async function isShown(browser: Browser, url: string, finding: Finding) {
  const { evidence, absent } = finding.judgment!;
  const result = await replay(browser, new URL(url).origin, finding.steps, { evidence, absent });
  return result.completed ? result.mismatch === undefined : undefined;
}

/** Serves one shop per bug, with only that bug fixed. */
async function serveSingles(bugs: Bug[]) {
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

async function main() {
  const { values } = parseArgs({
    options: { budget: { type: "string" }, check: { type: "boolean" } },
  });
  if (Boolean(values.budget) === Boolean(values.check)) throw new Error(USAGE);

  const fake = values.check ? await startFakeClaude(() => SCRIPT) : undefined;
  const settings = readSettings({ ...process.env, SENTINEL_AI_BUDGET: values.budget ?? "5" });
  if (!settings) throw new Error("The budget must be more than 0.");
  const client = fake && new Anthropic({ baseURL: fake.url, apiKey: "none", authToken: null });
  await checkAccess(settings.model, client);

  const bugs = await readBugs();
  const silent = bugs.filter((bug) => !bug.detect);
  const fixedDir = await createFixedShop(bugs);
  console.log("Building, crawling and exploring the shop with and without its bugs...");
  const shops = await Promise.all(
    [shopDir, fixedDir].map(async (dir) => {
      const url = await serveShop(dir);
      return { url, crawled: await crawl({ url }) };
    }),
  );
  const [explored, singles] = await Promise.all([
    Promise.all(
      shops.map(async ({ url, crawled }, index) => {
        const name = index === 0 ? "with bugs" : "fixed";
        const result = await explore({
          url,
          ...settings,
          client,
          paths: crawled.paths,
          known: crawled.findings,
          onProgress: (message) => console.log(`${name.padEnd(9)} ${message}`),
        });
        return { url, ...result };
      }),
    ),
    // Built meanwhile, to find out later which fix makes a problem go away.
    serveSingles(silent),
  ]);
  const [buggy, fixed] = explored;

  const browser = await launchBrowser();
  try {
    const falseAlarms = [...fixed.findings];
    const real: Finding[] = [];
    const unclear: Finding[] = [];
    for (const finding of buggy.findings) {
      const shown = await isShown(browser, fixed.url, finding);
      (shown === undefined ? unclear : shown ? falseAlarms : real).push(finding);
    }

    const matches = new Map<Finding, string[]>();
    for (const finding of real) {
      const gone = await Promise.all(
        singles.map(async ({ id, url }) =>
          (await isShown(browser, url, finding)) === false ? id : [],
        ),
      );
      matches.set(finding, gone.flat());
    }
    for (const [finding, ids] of matches) if (ids.length === 0) unclear.push(finding);

    console.log();
    const found = silent.filter((bug) => [...matches.values()].flat().includes(bug.id));
    for (const bug of silent) {
      console.log(`${found.includes(bug) ? "found " : "missed"}  ${bug.id}  ${bug.title}`);
    }
    for (const finding of falseAlarms) console.log(`FALSE ALARM    ${finding.message}`);
    for (const finding of unclear) console.log(`CHECK BY HAND  ${finding.message}`);
    console.log(
      `\nFound ${found.length} of ${silent.length} silent bugs. ${falseAlarms.length} false alarms.`,
    );
    const runs = { buggy, fixed };
    for (const [name, { stats }] of Object.entries(runs)) {
      const why = stats.error ? `${stats.stopped}: ${stats.error}` : stats.stopped;
      console.log(`${name}: ${stats.turns} turns, ${stats.rejected} reports rejected, ${why}`);
    }

    await mkdir(workDir, { recursive: true });
    const file = path.join(workDir, values.check ? "explore-check.json" : "explore.json");
    const report = {
      found: found.map((bug) => bug.id),
      falseAlarms,
      unclear,
      matches: [...matches].map(([finding, ids]) => ({ finding: finding.message, bugs: ids })),
      ...runs,
    };
    await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Details: ${path.relative(process.env.INIT_CWD ?? process.cwd(), file)}`);

    if (fake) {
      console.log("\nThis followed a script that knows the answers, so it isn't a score.");
      const oneEach = [...matches.values()].every((ids) => ids.length === 1);
      // The false claim is made in both shops, and is the only one that may pass in the fixed one.
      const expected = found.length === silent.length && falseAlarms.length === 2;
      if (!expected || !oneEach || unclear.length > 0) {
        throw new Error("The explorer or the scorer isn't working as it should.");
      }
    } else {
      const cost = buggy.stats.costUsd + fixed.stats.costUsd;
      console.log(`Estimated cost: $${cost.toFixed(2)}`);
      // A run that broke off isn't a fair score.
      if ([buggy, fixed].some(({ stats }) => stats.stopped === "error")) process.exitCode = 1;
    }
  } finally {
    await browser.close();
    fake?.close();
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

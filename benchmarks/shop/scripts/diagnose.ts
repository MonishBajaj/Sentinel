/**
 * Scores diagnoses on all 10 bugs. Each one is judged on two things:
 *   - cause: the first file it names is the one the reference fix changes
 *   - test: it fails while the bug is there, and passes once only that bug is fixed
 *
 * The findings come from the crawler and from a script that stands in for the AI explorer,
 * so the score doesn't depend on what an explorer happened to find.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { checkAccess, readSettings } from "@sentinel/agent";
import { crawl, type Finding } from "@sentinel/crawler";
import { diagnose, runSpec, Source, type Diagnosis } from "@sentinel/diagnosis";
import { explore } from "@sentinel/explorer";
import { startFakeClaude } from "@sentinel/explorer/testing";
import { firstMessage, scriptFor } from "./diagnose-script.ts";
import { CLAIMS, REAL_CLAIMS } from "./explore-script.ts";
import {
  readBugs,
  serveShop,
  serveSingles,
  shopDir,
  stopShops,
  workDir,
  type Bug,
} from "./shops.ts";

const USAGE = `Usage: pnpm bench:diagnose --budget <usd>
       pnpm bench:diagnose --check

Diagnoses the shop's 10 planted bugs, and scores the result.

Options:
  --budget <usd>   The most to spend on each bug
  --check          Follow a script instead of a model. Free, but not a score`;

/** Each one runs up to three browsers at once. */
const DIAGNOSES_AT_ONCE = 2;

interface Score {
  bug: Bug;
  finding: Finding;
  diagnosis: Diagnosis;
  causeFound: boolean;
  /** Undefined without a test. */
  passesWhenFixed?: boolean;
}

/** Pairs every bug with the finding that reports it. */
function pair(bugs: Bug[], findings: Finding[]): Map<string, Finding> {
  const pairs = new Map<string, Finding>();
  for (const { id, detect } of bugs) {
    const finding = findings.find(({ kind, target, message }) =>
      detect
        ? kind === detect.kind && target.includes(detect.target)
        : message === CLAIMS[id].title,
    );
    if (!finding) throw new Error(`Nothing reported ${id}, so it can't be diagnosed.`);
    pairs.set(id, finding);
  }
  return pairs;
}

async function main() {
  const { values } = parseArgs({
    options: { budget: { type: "string" }, check: { type: "boolean" } },
  });
  if (Boolean(values.budget) === Boolean(values.check)) throw new Error(USAGE);
  const settings = readSettings({ ...process.env, SENTINEL_AI_BUDGET: values.budget ?? "5" });
  if (!settings) throw new Error("The budget must be more than 0.");

  const bugs = await readBugs();
  let pairs = new Map<string, Finding>();
  const fake = await startFakeClaude((request) => {
    const opening = firstMessage(request);
    const match = [...pairs].find(([, { kind, message }]) =>
      opening.startsWith(`Problem (${kind}): ${message}\n`),
    );
    return match ? scriptFor(match[0]) : REAL_CLAIMS;
  });
  const scripted = new Anthropic({ baseURL: fake.url, apiKey: "none", authToken: null });
  const client = values.check ? scripted : new Anthropic();

  try {
    await checkAccess(settings.model, client);
    console.log("Building the shop and reproducing its bugs...");
    const url = await serveShop(shopDir);
    const { findings, paths } = await crawl({ url });
    const explored = await explore({ url, budgetUsd: 5, client: scripted, paths, known: findings });
    pairs = pair(bugs, [...findings, ...explored.findings]);

    console.log("Diagnosing each bug, and building a shop with only that bug fixed...");
    const source = await Source.load(shopDir);
    const waiting = [...bugs];
    const diagnoses = new Map<string, Diagnosis>();
    const work = async () => {
      for (let bug = waiting.shift(); bug; bug = waiting.shift()) {
        const finding = pairs.get(bug.id)!;
        const { apiFailed, ...diagnosis } = await diagnose(finding, {
          url,
          source,
          client,
          ...settings,
        });
        if (apiFailed && diagnosis.status === "unexplained") throw new Error(diagnosis.reason);
        diagnoses.set(bug.id, diagnosis);
        console.log(`${bug.id}  ${diagnosis.status} after ${diagnosis.turns} turns`);
      }
    };
    const [singles] = await Promise.all([
      serveSingles(bugs),
      ...Array.from({ length: DIAGNOSES_AT_ONCE }, work),
    ]);

    console.log("\nRunning each test on the shop with that bug fixed...\n");
    const judge = async (bug: Bug): Promise<Score> => {
      const diagnosis = diagnoses.get(bug.id)!;
      const score: Score = {
        bug,
        finding: pairs.get(bug.id)!,
        diagnosis,
        causeFound: diagnosis.status === "explained" && diagnosis.causes[0].file === bug.file,
      };
      if (diagnosis.status === "explained") {
        const fixed = singles.find(({ id }) => id === bug.id)!;
        const attempts = await runSpec(diagnosis.test, fixed.url);
        score.passesWhenFixed = attempts.every(({ outcome }) => outcome === "passed");
      }
      return score;
    };
    const scores: Score[] = [];
    for (let start = 0; start < bugs.length; start += DIAGNOSES_AT_ONCE) {
      scores.push(...(await Promise.all(bugs.slice(start, start + DIAGNOSES_AT_ONCE).map(judge))));
    }
    for (const { bug, ...score } of scores) {
      const cause = score.causeFound ? "ok   " : "WRONG";
      const test = score.passesWhenFixed ? "ok   " : "WRONG";
      console.log(`cause ${cause}  test ${test}  ${bug.id}  ${bug.title}`);
    }

    const causes = scores.filter((score) => score.causeFound).length;
    const tests = scores.filter((score) => score.passesWhenFixed).length;
    console.log(
      `\nRight file: ${causes} of ${bugs.length}. Good tests: ${tests} of ${bugs.length}.`,
    );

    await mkdir(workDir, { recursive: true });
    const file = path.join(workDir, values.check ? "diagnose-check.json" : "diagnose.json");
    await writeFile(file, `${JSON.stringify(scores, null, 2)}\n`);
    console.log(`Details: ${path.relative(process.env.INIT_CWD ?? process.cwd(), file)}`);

    if (values.check) {
      console.log("\nThis followed a script that knows the answers, so it isn't a score.");
      if (causes < bugs.length || tests < bugs.length) {
        throw new Error("The diagnosis or the scorer isn't working as it should.");
      }
    } else {
      const cost = scores.reduce((sum, { diagnosis }) => sum + diagnosis.costUsd, 0);
      console.log(`Estimated cost: $${cost.toFixed(2)}`);
    }
  } finally {
    fake.close();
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

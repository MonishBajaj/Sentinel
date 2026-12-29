/**
 * Scores fixes on all 10 bugs. Sentinel's own checks don't count here: each fix that passed
 * them is judged again by the answer key, which the model never sees.
 *   - fixed: the bug's spec passes with the fix
 *   - intact: so do all control specs, which cover the flows that already worked
 *
 * The diagnoses come from a script and are right, so this only measures fixing.
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { checkAccess, readSettings } from "@sentinel/agent";
import type { Finding } from "@sentinel/crawler";
import { diagnose, Source } from "@sentinel/diagnosis";
import { startFakeClaude, type Turn } from "@sentinel/explorer/testing";
import { fix, Workshop, type Fix } from "@sentinel/fixer";
import { serveApp } from "@sentinel/sandbox";
import { firstMessage, scriptFor } from "./diagnose-script.ts";
import { REAL_CLAIMS } from "./explore-script.ts";
import { reproduceBugs } from "./findings.ts";
import { fixScript } from "./fix-script.ts";
import {
  mustRun,
  readBugs,
  root,
  runSpecs,
  serveShop,
  shopDir,
  stopShops,
  workDir,
  type Bug,
} from "./shops.ts";

const USAGE = `Usage: pnpm bench:fix --budget <usd>
       pnpm bench:fix --check

Fixes the shop's 10 planted bugs one by one, and scores the result. Needs Docker.

Options:
  --budget <usd>   The most to spend on each bug
  --check          Follow a script instead of a model. Free, but not a score
  --bugs <ids>     Only these, such as SHOP-003,SHOP-005`;

/** Each one runs a sandbox and a crawl. */
const FIXES_AT_ONCE = 2;
const appPath = "apps/shop";
const caFile = process.env.SENTINEL_CA_FILE;

interface Score {
  bug: Bug;
  result: Fix;
  fixed: boolean;
  intact: boolean;
}

/** Applies a patch to a copy of the shop, as a user would, and reads the changed files. */
async function patchedFiles(id: string, { patch, files }: Extract<Fix, { status: "verified" }>) {
  const dir = path.join(workDir, `fix-${id}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const file of files) await cp(path.join(root, file), path.join(dir, file));
  await writeFile(path.join(dir, "fix.patch"), patch);
  // The ceiling stops git from finding the outer repository, so paths resolve from `dir`.
  await mustRun("git", ["apply", "fix.patch"], dir, { GIT_CEILING_DIRECTORIES: workDir });
  const entries = files.map(async (file) => [
    path.posix.relative(appPath, file),
    await readFile(path.join(dir, file), "utf8"),
  ]);
  return Object.fromEntries(await Promise.all(entries)) as Record<string, string>;
}

/** Runs the answer key on a shop with the fix. The model's code only runs in the sandbox. */
async function judge(bug: Bug, result: Fix): Promise<Score> {
  if (result.status === "none") return { bug, result, fixed: false, intact: false };
  const files = await patchedFiles(bug.id, result);
  const app = await serveApp({ repoDir: root, appPath, caFile, files });
  try {
    const outcomes = await runSpecs(app.url, `results-fix-${bug.id}`, `${bug.id}|CONTROL`);
    const controls = [...outcomes].filter(([title]) => title.startsWith("CONTROL"));
    return {
      bug,
      result,
      fixed: outcomes.get(bug.id)?.passed === true,
      intact: controls.length > 0 && controls.every(([, { passed }]) => passed),
    };
  } finally {
    await app.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      budget: { type: "string" },
      check: { type: "boolean" },
      bugs: { type: "string" },
    },
  });
  if (Boolean(values.budget) === Boolean(values.check)) throw new Error(USAGE);
  const settings = readSettings({ ...process.env, SENTINEL_AI_BUDGET: values.budget ?? "5" });
  if (!settings) throw new Error("The budget must be more than 0.");

  const all = await readBugs();
  const wanted = values.bugs?.split(",") ?? all.map(({ id }) => id);
  const unknown = wanted.filter((id) => !all.some((bug) => bug.id === id));
  if (unknown.length > 0) throw new Error(`There is no bug called ${unknown.join(", ")}.`);
  const bugs = all.filter(({ id }) => wanted.includes(id));
  const fixes = new Map<string, Turn[]>();
  for (const bug of all) fixes.set(bug.id, await fixScript(bug));
  let pairs = new Map<string, Finding>();
  const fake = await startFakeClaude((request) => {
    const opening = firstMessage(request);
    for (const [id, { kind, message }] of pairs) {
      if (opening.startsWith(`Problem (${kind}): ${message}\n`)) return scriptFor(id);
      if (opening.startsWith(`Fix this problem (${kind}): ${message}\n`)) return fixes.get(id)!;
    }
    return REAL_CLAIMS;
  });
  const scripted = new Anthropic({ baseURL: fake.url, apiKey: "none", authToken: null });
  const client = values.check ? scripted : new Anthropic();
  let workshop: Workshop | undefined;

  try {
    await checkAccess(settings.model, client);
    console.log("Building the shop and reproducing its bugs...");
    const url = await serveShop(shopDir);
    pairs = await reproduceBugs(all, url, scripted);
    const source = await Source.load(shopDir);
    workshop = await Workshop.open({ repoDir: root, appPath, caFile }, [...pairs.values()]);

    console.log("Fixing each bug, and judging the fixes...\n");
    const scores: Score[] = [];
    const waiting = [...bugs];
    const work = async () => {
      for (let bug = waiting.shift(); bug; bug = waiting.shift()) {
        const finding = pairs.get(bug.id)!;
        const diagnosis = await diagnose(finding, { url, source, client: scripted, budgetUsd: 5 });
        if (diagnosis.status === "unexplained") throw new Error(`${bug.id}: ${diagnosis.reason}`);
        const { apiFailed, ...result } = await fix(finding, diagnosis, {
          workshop: workshop!,
          source,
          appPath,
          client,
          ...settings,
        });
        if (apiFailed && result.status === "none") throw new Error(result.reason);
        const score = await judge(bug, result);
        scores.push(score);
        const verdict =
          result.status === "none"
            ? "none "
            : score.fixed && score.intact
              ? "ok   "
              : score.fixed
                ? "BREAKS SOMETHING"
                : "WRONG";
        const tries = `${result.attempts} ${result.attempts === 1 ? "attempt" : "attempts"}`;
        console.log(`${verdict} ${bug.id}  ${bug.title} (${tries})`);
        if (result.status === "none") console.log(`      ${result.reason}`);
      }
    };
    await Promise.all(Array.from({ length: FIXES_AT_ONCE }, work));
    scores.sort((a, b) => a.bug.id.localeCompare(b.bug.id));

    const shown = scores.filter(({ result }) => result.status === "verified");
    const good = shown.filter(({ fixed, intact }) => fixed && intact);
    console.log(
      `\nGood fixes: ${good.length} of ${bugs.length}. Bad fixes that got through: ${shown.length - good.length}.`,
    );
    const file = path.join(workDir, values.check ? "fix-check.json" : "fix.json");
    await writeFile(file, `${JSON.stringify(scores, null, 2)}\n`);
    console.log(`Details: ${path.relative(process.env.INIT_CWD ?? process.cwd(), file)}`);

    if (values.check) {
      console.log("\nThis followed a script that knows the answers, so it isn't a score.");
      if (good.length < bugs.length) {
        throw new Error("The fixer or the scorer isn't working as it should.");
      }
    } else {
      const cost = scores.reduce((sum, { result }) => sum + result.costUsd, 0);
      console.log(`Estimated cost: $${cost.toFixed(2)}`);
    }
  } finally {
    await workshop?.close();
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

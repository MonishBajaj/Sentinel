import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { crawl, type Finding } from "@sentinel/crawler";
import { isLocalUrl } from "@sentinel/crawler/local-url";
import { checkAccess, explore, readSettings, type ExploreResult } from "@sentinel/explorer";
import { serveApp, type ServedApp } from "@sentinel/sandbox";

const USAGE = `Usage: pnpm crawl <app> [options]
       pnpm crawl --url <local url> [options]

Explores a web app in a real browser and reports what is clearly broken.
With <app>, the app is built and served from the sandbox, which needs Docker.
With --url, it crawls an app that is already running on this computer.

The crawler clicks every button and submits every form it finds.

With --ai-budget, Claude then looks for behaviour that is wrong but raises no error. The
text of the app's pages is sent to the Claude API.

Options:
  --out <dir>         Where to write report.json and screenshots (default sentinel-report)
  --ai-budget <usd>   Turn on the AI explorer, and spend at most about this much

Exit codes: 0 nothing found, 1 problems found, 2 the crawl couldn't run.`;

function findRepo(start: string): string {
  let dir = start;
  while (!existsSync(path.join(dir, "pnpm-lock.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`No pnpm-lock.yaml found in or above ${start}`);
    dir = parent;
  }
  return dir;
}

function printFinding(finding: Finding) {
  const seen = `${finding.reproduced}/${finding.attempts} replays`;
  console.log(`\n${finding.id}  ${finding.kind}  (${finding.status}, ${seen})`);
  console.log(`  ${finding.message.split("\n")[0].slice(0, 200)}`);
  if (finding.judgment) {
    console.log(`  Expected: ${finding.judgment.expected}`);
    console.log(`  Actual:   ${finding.judgment.actual}`);
  }
  finding.instructions.forEach((text, index) => console.log(`  ${index + 1}. ${text}`));
}

function printExploration({ stats, summary }: ExploreResult) {
  console.log(`\nAI explorer: ${stats.turns} turns, about $${stats.costUsd.toFixed(2)}`);
  if (summary) console.log(summary);
  if (stats.error) console.log(stats.error);
  if (stats.stopped !== "finished") {
    console.log(`It stopped early (${stats.stopped}), so it didn't test everything it meant to.`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string" },
      out: { type: "string", default: "sentinel-report" },
      "ai-budget": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help || positionals.length + (values.url ? 1 : 0) !== 1) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  if (values.url && !isLocalUrl(values.url)) {
    throw new Error("The crawler submits forms, so it only runs against apps on this computer.");
  }

  const ai = readSettings({ ...process.env, SENTINEL_AI_BUDGET: values["ai-budget"] });
  if (ai) await checkAccess(ai.model);

  const controller = new AbortController();
  let served: ServedApp | undefined;
  for (const event of ["SIGINT", "SIGTERM"] as const) {
    process.once(event, async () => {
      controller.abort(new Error("Cancelled."));
    });
  }

  try {
    if (!values.url) {
      const appDir = path.resolve(positionals[0]);
      const repoDir = findRepo(appDir);
      console.log("Building the app in the sandbox...");
      served = await serveApp({
        repoDir,
        appPath: path.relative(repoDir, appDir) || ".",
        caFile: process.env.SENTINEL_CA_FILE,
        signal: controller.signal,
      });
    }
    const outDir = path.resolve(values.out);
    const url = values.url ?? served!.url;
    const onProgress = (message: string) => console.log(message);
    const { signal } = controller;
    const result = await crawl({ url, outDir, signal, onProgress });
    const { paths, findings: known } = result;
    const explored =
      ai && (await explore({ url, outDir, signal, onProgress, paths, known, ...ai }));
    const findings = [...known, ...(explored?.findings ?? [])];
    const report = {
      ...result,
      findings,
      ai: explored && { ...explored.stats, summary: explored.summary, log: explored.log },
      serverLog: await served?.logs(),
    };
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

    findings.forEach(printFinding);
    if (explored) printExploration(explored);
    const { pages, actions, durationMs } = result.stats;
    const seconds = (durationMs / 1000).toFixed(1);
    console.log(`\n${findings.length} problems on ${pages} pages, ${actions} actions, ${seconds}s`);
    if (result.truncated) console.log("Stopped at a limit, so some of the app wasn't explored.");
    console.log(`Report: ${path.relative(process.cwd(), outDir)}/report.json`);
    process.exitCode = findings.length > 0 ? 1 : 0;
  } finally {
    await served?.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
});

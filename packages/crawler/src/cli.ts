import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { serveApp, type ServedApp } from "@sentinel/sandbox";
import { crawl } from "./crawl.ts";
import type { Finding } from "./types.ts";

const USAGE = `Usage: pnpm crawl <app> [--out <dir>]
       pnpm crawl --url <local url> [--out <dir>]

Explores a web app in a real browser and reports what is clearly broken.
With <app>, the app is built and served from the sandbox, which needs Docker.
With --url, it crawls an app that is already running on this computer.

The crawler clicks every button and submits every form it finds.

Options:
  --out <dir>   Where to write report.json and screenshots (default sentinel-report)

Exit codes: 0 nothing found, 1 problems found, 2 the crawl couldn't run.`;

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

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
  finding.instructions.forEach((text, index) => console.log(`  ${index + 1}. ${text}`));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string" },
      out: { type: "string", default: "sentinel-report" },
      help: { type: "boolean" },
    },
  });
  if (values.help || positionals.length + (values.url ? 1 : 0) !== 1) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  if (values.url && !LOCAL_HOSTS.includes(new URL(values.url).hostname)) {
    throw new Error("The crawler submits forms, so it only runs against apps on this computer.");
  }

  const controller = new AbortController();
  let served: ServedApp | undefined;
  for (const event of ["SIGINT", "SIGTERM"] as const) {
    process.once(event, async () => {
      controller.abort(new Error("Cancelled."));
      if (!served) return; // serveApp cleans up after itself.
      await served.close();
      process.exit(2);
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
    const result = await crawl({
      url: values.url ?? served!.url,
      outDir,
      onProgress: (message) => console.log(message),
    });
    const report = { ...result, serverLog: await served?.logs() };
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

    result.findings.forEach(printFinding);
    const { pages, actions, durationMs } = result.stats;
    const seconds = (durationMs / 1000).toFixed(1);
    console.log(
      `\n${result.findings.length} problems on ${pages} pages, ${actions} actions, ${seconds}s`,
    );
    if (result.truncated) console.log("Stopped at a limit, so some of the app wasn't explored.");
    console.log(`Report: ${path.relative(process.cwd(), outDir)}/report.json`);
    process.exitCode = result.findings.length > 0 ? 1 : 0;
  } finally {
    await served?.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
});

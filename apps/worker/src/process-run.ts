import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DIAGNOSIS_SHARE, EXPLORING_SHARE, type AiSettings } from "@sentinel/agent";
import { crawl, type Finding } from "@sentinel/crawler";
import { isLocalUrl } from "@sentinel/crawler/local-url";
import {
  addEvent,
  addFinding,
  addServerLog,
  finishRun,
  heartbeat,
  saveDiagnosis,
  saveFix,
  type AiStats,
  type claimRun,
  type Database,
  type Outcome,
} from "@sentinel/db";
import { diagnoseAll } from "@sentinel/diagnosis";
import { explore } from "@sentinel/explorer";
import { fixAll } from "@sentinel/fixer";
import { serveApp, type ServedApp } from "@sentinel/sandbox";

const HEARTBEAT_MS = 2_000;
/** Projects with a folder are looked up inside this repository. */
const REPO_DIR = path.resolve(
  process.env.SENTINEL_REPO_DIR ?? path.join(import.meta.dirname, "../../.."),
);

type Claim = NonNullable<Awaited<ReturnType<typeof claimRun>>>;

class Cancelled extends Error {}

/** Does one run from start to finish and saves everything it learns along the way. */
export async function processRun(
  db: Database,
  workerId: string,
  { run, project }: Claim,
  ai: AiSettings | undefined,
  shutdown: AbortSignal,
): Promise<Outcome["status"]> {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown]);

  const beat = setInterval(async () => {
    // A failed heartbeat is retried by the next one.
    const answer = await heartbeat(db, run.id, workerId).catch(() => "continue");
    if (answer !== "continue") controller.abort(new Cancelled());
  }, HEARTBEAT_MS);

  // Saved one after another, so the log keeps its order.
  let log = Promise.resolve();
  const say = (message: string) => {
    log = log.then(() => addEvent(db, run.id, message)).catch(() => {});
  };

  const outDir = await mkdtemp(path.join(tmpdir(), "sentinel-run-"));
  let served: ServedApp | undefined;
  let outcome: Outcome;
  try {
    if (project.appPath) {
      say("Building the app in the sandbox");
      served = await serveApp({
        repoDir: REPO_DIR,
        appPath: project.appPath,
        caFile: process.env.SENTINEL_CA_FILE,
        signal,
        onStep: (step) =>
          say(`${step.name}: ${step.status} (${(step.durationMs / 1000).toFixed(1)}s)`),
      });
    }
    const url = served?.url ?? project.url ?? "";
    if (!isLocalUrl(url)) throw new Error("Only apps on this computer can be crawled.");

    const onFinding = async (finding: Finding) => {
      const screenshot = finding.screenshot
        ? await readFile(path.join(outDir, finding.screenshot)).catch(() => undefined)
        : undefined;
      await addFinding(db, run.id, finding, screenshot);
    };
    const shared = { url, outDir, signal, onProgress: say, onFinding };

    say("Crawling");
    const result = await crawl(shared);

    let aiStats: AiStats | undefined;
    if (ai) {
      say("AI explorer: looking for problems that raise no error");
      const { paths, findings: known } = result;
      const { model, budgetUsd } = ai;
      const { stats, summary, findings } = await explore({
        ...shared,
        model,
        budgetUsd: budgetUsd * EXPLORING_SHARE,
        paths,
        known,
      });
      const { costUsd, turns, rejected, stopped, error } = stats;
      aiStats = { model, budgetUsd, costUsd, turns, rejected, stopped, error, summary };
      say(`AI explorer: done after ${turns} turns`);

      // Without a folder there is no source code to look at.
      if (project.appPath && stopped !== "error") {
        const all = [...known, ...findings];
        const diagnoses = await diagnoseAll({
          url,
          appDir: path.resolve(REPO_DIR, project.appPath),
          findings: all,
          serverLog: await served?.logs(),
          model,
          budgetUsd: (budgetUsd - costUsd) * DIAGNOSIS_SHARE,
          signal,
          onProgress: say,
          onDiagnosis: ({ id }, diagnosis) => saveDiagnosis(db, run.id, id, diagnosis),
        });
        for (const diagnosis of diagnoses.values()) aiStats.costUsd += diagnosis.costUsd;

        const fixes = await fixAll({
          repoDir: REPO_DIR,
          appPath: project.appPath,
          caFile: process.env.SENTINEL_CA_FILE,
          findings: all,
          diagnoses,
          model,
          budgetUsd: budgetUsd - aiStats.costUsd,
          signal,
          onProgress: say,
          onFix: ({ id }, fix) => saveFix(db, run.id, id, fix),
        });
        for (const fix of fixes.values()) aiStats.costUsd += fix.costUsd;
      }
    }
    if (served) await addServerLog(db, run.id, await served.logs());
    outcome = {
      status: "completed",
      stats: result.stats,
      truncated: result.truncated,
      ai: aiStats,
    };
  } catch (error) {
    outcome =
      signal.reason instanceof Cancelled
        ? { status: "cancelled" }
        : { status: "failed", error: messageOf(shutdown.aborted ? shutdown.reason : error) };
  } finally {
    await served?.close();
    await rm(outDir, { recursive: true, force: true });
    clearInterval(beat);
  }

  await log;
  await finishRun(db, run.id, workerId, outcome);
  return outcome.status;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { claimRun, connect, failStaleRuns } from "@sentinel/db";
import { readSettings } from "@sentinel/explorer";
import { processRun } from "./process-run.ts";

const POLL_MS = 1_000;

const workerId = `${hostname()}-${randomUUID().slice(0, 8)}`;
const ai = readSettings();
const db = connect();
const shutdown = new AbortController();
for (const event of ["SIGINT", "SIGTERM"] as const) {
  process.on(event, () => shutdown.abort(new Error("The worker was stopped.")));
}

console.log(
  ai
    ? `The AI explorer is on, and can spend up to $${ai.budgetUsd.toFixed(2)} per run.`
    : "The AI explorer is off. Set SENTINEL_AI_BUDGET to turn it on.",
);
console.log(`Worker ${workerId} is waiting for runs.`);
while (!shutdown.signal.aborted) {
  try {
    await failStaleRuns(db);
    const claim = await claimRun(db, workerId);
    if (claim) {
      console.log(`Run ${claim.run.id}: ${claim.project.name}`);
      const status = await processRun(db, workerId, claim, ai, shutdown.signal);
      console.log(`Run ${claim.run.id}: ${status}`);
      continue;
    }
  } catch (error) {
    // Most likely the database is restarting. Keep trying.
    console.error(error instanceof Error ? error.message || error : error);
  }
  await sleep(POLL_MS, undefined, { signal: shutdown.signal }).catch(() => {});
}
await db.close();

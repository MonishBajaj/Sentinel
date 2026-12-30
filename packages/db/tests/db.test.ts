import type { Finding } from "@sentinel/crawler";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { connect, databaseUrl, type Database } from "../src/client.ts";
import { migrateDatabase } from "../src/migrate.ts";
import {
  addEvent,
  addFinding,
  cancelRun,
  claimApproval,
  claimRun,
  createProject,
  failStaleRuns,
  finishApproval,
  finishRun,
  getEvidence,
  getProject,
  getRunSnapshot,
  heartbeat,
  listProjects,
  saveDiagnosis,
  saveFix,
  startRun,
} from "../src/queries.ts";

// A separate database, so the tests never touch real runs.
const url = new URL(databaseUrl());
url.pathname = "/sentinel_db_test";

let db: Database;

beforeAll(async () => {
  await migrateDatabase(url.href);
  db = connect(url.href);
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.execute(sql`truncate projects cascade`);
});

const newProject = (name = "Shop") => createProject(db, { name, appPath: "apps/shop" });

async function runningRun() {
  const project = await newProject();
  const id = await startRun(db, project.id);
  await claimRun(db, "w1");
  return id;
}

const FINDING: Omit<Finding, "id"> = {
  kind: "http-5xx",
  target: "GET /x",
  message: "bad\0news",
  page: "/x",
  steps: [{ type: "visit", path: "/x" }],
  instructions: ["Open /x"],
  reproduced: 3,
  attempts: 3,
  status: "confirmed",
};

describe("queue", () => {
  it("gives each run to exactly one of many workers", async () => {
    const ids = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(await startRun(db, (await newProject(`P${index}`)).id));
    }
    const claims = await Promise.all(
      Array.from({ length: 10 }, (_, index) => claimRun(db, `w${index}`)),
    );
    const claimed = claims.flatMap((claim) => (claim ? [claim.run.id] : []));
    expect(claimed.sort()).toEqual(ids.sort());
  });

  it("starts one run when asked many times at once", async () => {
    const project = await newProject();
    const ids = await Promise.all(Array.from({ length: 10 }, () => startRun(db, project.id)));
    expect(new Set(ids).size).toBe(1);
    expect((await getProject(db, project.id))?.history).toHaveLength(1);
  });

  it("allows a new run once the last one is over", async () => {
    const project = await newProject();
    const first = await startRun(db, project.id);
    await claimRun(db, "w1");
    await finishRun(db, first, "w1", { status: "failed", error: "x" });
    expect(await startRun(db, project.id)).not.toBe(first);
  });

  it("cancels a queued run at once and a running one through its heartbeat", async () => {
    const queued = await startRun(db, (await newProject()).id);
    await cancelRun(db, queued);
    expect((await getRunSnapshot(db, queued))?.status).toBe("cancelled");

    const running = await runningRun();
    expect(await heartbeat(db, running, "w1")).toBe("continue");
    await cancelRun(db, running);
    expect((await getRunSnapshot(db, running))?.status).toBe("running");
    expect(await heartbeat(db, running, "w1")).toBe("cancel");
  });

  it("fails a run whose worker vanished, and ignores that worker afterwards", async () => {
    const id = await runningRun();
    expect(await failStaleRuns(db)).toBe(0);
    await db.execute(sql`update runs set heartbeat_at = now() - interval '1 minute'`);
    expect(await failStaleRuns(db)).toBe(1);
    expect(await heartbeat(db, id, "w1")).toBe("lost");
    await finishRun(db, id, "w1", { status: "cancelled" });
    expect((await getRunSnapshot(db, id))?.status).toBe("failed");
  });
});

describe("results", () => {
  it("stores findings with their evidence, even with null characters", async () => {
    const id = await runningRun();
    await addEvent(db, id, "Crawling");
    await addFinding(db, id, { ...FINDING, id: "F-10" });
    await addFinding(db, id, { ...FINDING, id: "F-2" }, new Uint8Array([1, 2, 255]));

    const snapshot = await getRunSnapshot(db, id);
    expect(snapshot?.events.map((event) => event.message)).toEqual(["Crawling"]);
    expect(snapshot?.findings.map((item) => item.label)).toEqual(["F-2", "F-10"]);
    expect(snapshot?.findings[0].message).toBe("badnews");
    const file = await getEvidence(db, snapshot!.findings[0].screenshotId!);
    expect([...file.data]).toEqual([1, 2, 255]);
  });

  it("stores what the AI explorer found and how it went", async () => {
    const id = await runningRun();
    const judgment = {
      expected: "Count: 1",
      actual: "Count: 2",
      basis: "The page says so",
      evidence: ["Count: 2"],
      absent: [],
    };
    await addFinding(db, id, { ...FINDING, id: "F-1", kind: "wrong-behavior", judgment });
    const ai = {
      model: "m",
      budgetUsd: 1,
      costUsd: 0.25,
      turns: 9,
      rejected: 0,
      stopped: "finished" as const,
      summary: "All\0 good",
    };
    const stats = { pages: 1, actions: 1, states: 1, durationMs: 1 };
    await finishRun(db, id, "w1", { status: "completed", stats, truncated: false, ai });

    const snapshot = await getRunSnapshot(db, id);
    expect(snapshot?.findings[0].judgment).toEqual(judgment);
    expect(snapshot?.ai).toEqual({ ...ai, summary: "All good" });
  });

  it("adds a diagnosis to the right finding", async () => {
    const id = await runningRun();
    await addFinding(db, id, { ...FINDING, id: "F-1" });
    await addFinding(db, id, { ...FINDING, id: "F-2" });
    const shared = { status: "unexplained" as const, costUsd: 0.1, turns: 2 };
    await saveDiagnosis(db, id, "F-2", { ...shared, reason: "No\0 idea" });
    const snapshot = await getRunSnapshot(db, id);
    expect(snapshot?.findings.map((finding) => finding.diagnosis)).toEqual([
      null,
      { ...shared, reason: "No idea" },
    ]);
  });

  it("adds a fix to the right finding", async () => {
    const id = await runningRun();
    await addFinding(db, id, { ...FINDING, id: "F-1" });
    await addFinding(db, id, { ...FINDING, id: "F-2" });
    const fix = { status: "none" as const, reason: "No", costUsd: 0.1, turns: 2, attempts: 1 };
    await saveFix(db, id, "F-1", fix);
    const snapshot = await getRunSnapshot(db, id);
    expect(snapshot?.findings.map((finding) => finding.fix)).toEqual([fix, null]);
  });

  it("lets one caller at a time act on an approved fix", async () => {
    const id = await runningRun();
    await addFinding(db, id, { ...FINDING, id: "F-1" });
    const [{ id: findingId }] = (await getRunSnapshot(db, id))!.findings;
    const approve = () => claimApproval(db, findingId, "acme/shop");
    const shared = { costUsd: 0, turns: 1, summary: "", explanation: "" };
    const test = { name: "", source: "", checkLines: [], failure: "", runs: 3 };
    await saveDiagnosis(db, id, "F-1", { ...shared, status: "explained", causes: [], test });

    await saveFix(db, id, "F-1", { ...shared, attempts: 1, status: "none", reason: "" });
    expect(await approve()).toEqual({ status: "no-fix" });
    const proof = { runs: 3, crawl: { pages: 1, actions: 1 } };
    const fix = {
      ...shared,
      attempts: 1,
      status: "verified" as const,
      patch: "p",
      files: [],
      proof,
    };
    await saveFix(db, id, "F-1", fix);

    const answers = await Promise.all([approve(), approve(), approve()]);
    expect(answers.map(({ status }) => status).sort()).toEqual(["busy", "busy", "claimed"]);

    await finishApproval(db, findingId, { error: "No luck" });
    const pullRequest = async () => (await getRunSnapshot(db, id))!.findings[0].pullRequest;
    expect(await pullRequest()).toMatchObject({ status: "failed", error: "No luck" });

    expect(await approve()).toMatchObject({ status: "claimed", finding: { id: findingId, fix } });
    await db.execute(sql`update pull_requests set approved_at = now() - interval '3 minutes'`);
    expect(await approve()).toMatchObject({ status: "claimed" });

    await finishApproval(db, findingId, { number: 4, url: "https://x/4" });
    expect(await approve()).toEqual({ status: "open", number: 4, url: "https://x/4" });
    expect(await pullRequest()).toMatchObject({ status: "open", number: 4, error: null });
  });

  it("lists each project with its latest run", async () => {
    await newProject("Idle");
    const id = await runningRun();
    const list = await listProjects(db);
    expect(list.map(({ project, run }) => [project.name, run?.id])).toEqual([
      ["Idle", undefined],
      ["Shop", id],
    ]);
    expect(list[1].run?.findings).toBe(0);
  });

  it("counts problems in the project list and history", async () => {
    const id = await runningRun();
    await addFinding(db, id, { ...FINDING, id: "F-1" });
    await addFinding(db, id, { ...FINDING, id: "F-2" });
    const [{ project, run }] = await listProjects(db);
    expect(run?.findings).toBe(2);
    expect((await getProject(db, project.id))?.history[0].findings).toBe(2);
  });
});

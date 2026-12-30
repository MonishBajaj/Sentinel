import type { Finding } from "@sentinel/crawler";
import type { Diagnosis } from "@sentinel/diagnosis/types";
import type { Fix } from "@sentinel/fixer/types";
import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { Database } from "./client.ts";
import {
  evidence,
  findings,
  projects,
  pullRequests,
  runEvents,
  runs,
  type AiStats,
  type RunStats,
} from "./schema.ts";

export type Project = typeof projects.$inferSelect;
export type Run = typeof runs.$inferSelect;

const ACTIVE = ["queued", "running"] as const;
const STALE_AFTER = sql`now() - interval '30 seconds'`;
const MAX_ERROR = 4_000;

/** Postgres can't store null characters, and tested apps can put them anywhere. */
function clean<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll("\0", "") as T;
  if (Array.isArray(value)) return value.map(clean) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)])) as T;
  }
  return value;
}

// ---- Projects ----

export async function createProject(
  db: Database,
  values: { name: string; appPath: string } | { name: string; url: string },
): Promise<Project> {
  const [project] = await db.insert(projects).values(values).returning();
  return project;
}

// Written out in full: Drizzle shortens `runs.id` to `id` in single-table queries, which
// would mean `findings.id` here and silently count nothing.
const findingCount = sql<number>`(select count(*)::int from "findings" where "findings"."run_id" = "runs"."id")`;

export async function listProjects(db: Database) {
  const latest = db
    .selectDistinctOn([runs.projectId], {
      projectId: runs.projectId,
      id: runs.id,
      status: runs.status,
      createdAt: runs.createdAt,
      findings: findingCount.as("findings"),
    })
    .from(runs)
    .orderBy(runs.projectId, desc(runs.createdAt))
    .as("latest");
  return db
    .select({
      project: projects,
      run: {
        id: latest.id,
        status: latest.status,
        createdAt: latest.createdAt,
        findings: latest.findings,
      },
    })
    .from(projects)
    .leftJoin(latest, eq(latest.projectId, projects.id))
    .orderBy(asc(projects.createdAt));
}

export async function getProject(db: Database, id: string) {
  const [project] = await db.select().from(projects).where(eq(projects.id, id));
  if (!project) return undefined;
  const history = await db
    .select({ run: runs, findings: findingCount })
    .from(runs)
    .where(eq(runs.projectId, id))
    .orderBy(desc(runs.createdAt))
    .limit(50);
  return { project, history };
}

// ---- Starting, cancelling and watching runs ----

/** Queues a run. If the project already has an active one, returns that instead. */
export async function startRun(db: Database, projectId: string): Promise<string> {
  // Twice, in case the active run finishes between the insert and the select.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [created] = await db
      .insert(runs)
      .values({ projectId })
      .onConflictDoNothing()
      .returning({ id: runs.id });
    if (created) return created.id;
    const [active] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), inArray(runs.status, ACTIVE)));
    if (active) return active.id;
  }
  throw new Error("Couldn't start a run. Please try again.");
}

/** Cancels a queued run at once. A running one stops at the worker's next heartbeat. */
export async function cancelRun(db: Database, id: string) {
  await db
    .update(runs)
    .set({
      cancelRequested: true,
      status: sql`case when ${runs.status} = 'queued' then 'cancelled'::run_status else ${runs.status} end`,
      finishedAt: sql`case when ${runs.status} = 'queued' then now() end`,
    })
    .where(and(eq(runs.id, id), inArray(runs.status, ACTIVE)));
}

/** Everything the run page shows. Sent to the browser, so it holds no file contents. */
export async function getRunSnapshot(db: Database, id: string) {
  const [row] = await db
    .select({ run: runs, project: projects })
    .from(runs)
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .where(eq(runs.id, id));
  if (!row) return undefined;
  const { run, project } = row;

  const [events, found, files, pulls] = await Promise.all([
    db
      .select({ id: runEvents.id, message: runEvents.message, createdAt: runEvents.createdAt })
      .from(runEvents)
      .where(eq(runEvents.runId, id))
      .orderBy(asc(runEvents.id)),
    db.select().from(findings).where(eq(findings.runId, id)),
    db
      .select({ id: evidence.id, findingId: evidence.findingId, kind: evidence.kind })
      .from(evidence)
      .where(eq(evidence.runId, id)),
    db
      .select({ pull: pullRequests })
      .from(pullRequests)
      .innerJoin(findings, eq(findings.id, pullRequests.findingId))
      .where(eq(findings.runId, id)),
  ]);

  const pullOf = (findingId: string) => {
    const pull = pulls.find((entry) => entry.pull.findingId === findingId)?.pull;
    if (!pull) return null;
    const { repo, status, number, url, error } = pull;
    return { repo, status, number, url, error };
  };
  const labelNumber = (label: string) => Number(label.split("-")[1]);
  return {
    id: run.id,
    status: run.status,
    cancelRequested: run.cancelRequested,
    stats: run.stats,
    ai: run.ai,
    truncated: run.truncated,
    error: run.error,
    project: { id: project.id, name: project.name, target: project.appPath ?? project.url ?? "" },
    events: events.map((event) => ({
      id: event.id,
      message: event.message,
      seconds: Math.max(0, (event.createdAt.getTime() - run.createdAt.getTime()) / 1000),
    })),
    findings: found
      .sort((a, b) => labelNumber(a.label) - labelNumber(b.label))
      .map((finding) => ({
        id: finding.id,
        label: finding.label,
        kind: finding.kind,
        message: finding.message,
        stack: finding.stack,
        page: finding.page,
        instructions: finding.instructions,
        reproduced: finding.reproduced,
        attempts: finding.attempts,
        status: finding.status,
        judgment: finding.judgment,
        diagnosis: finding.diagnosis,
        fix: finding.fix,
        pullRequest: pullOf(finding.id),
        screenshotId: files.find((file) => file.findingId === finding.id)?.id ?? null,
      })),
    serverLogId: files.find((file) => file.kind === "server-log")?.id ?? null,
  };
}

export type RunSnapshot = NonNullable<Awaited<ReturnType<typeof getRunSnapshot>>>;

export async function getEvidence(db: Database, id: string) {
  const [file] = await db
    .select({ kind: evidence.kind, data: evidence.data })
    .from(evidence)
    .where(eq(evidence.id, id));
  return file;
}

// ---- Approving fixes ----

/** An attempt to open a pull request that takes longer than this was cut off. */
const OPENING_TIMEOUT = sql`now() - interval '2 minutes'`;

export type Approval =
  | { status: "claimed"; finding: ApprovedFinding }
  | { status: "open"; number: number; url: string }
  | { status: "busy" }
  | { status: "no-fix" };
type ApprovedFinding = Omit<typeof findings.$inferSelect, "diagnosis" | "fix"> & {
  diagnosis: Extract<Diagnosis, { status: "explained" }>;
  fix: Extract<Fix, { status: "verified" }>;
};

/** Records that a person approved a fix. Only one caller at a time gets to act on it. */
export async function claimApproval(
  db: Database,
  findingId: string,
  repo: string,
): Promise<Approval> {
  const [finding] = await db.select().from(findings).where(eq(findings.id, findingId));
  const { diagnosis, fix } = finding ?? {};
  if (fix?.status !== "verified" || diagnosis?.status !== "explained") return { status: "no-fix" };

  const values = { repo, status: "opening" as const, error: null, approvedAt: sql`now()` };
  const [claimed] = await db
    .insert(pullRequests)
    .values({ findingId, ...values })
    .onConflictDoUpdate({
      target: pullRequests.findingId,
      set: values,
      setWhere: or(
        eq(pullRequests.status, "failed"),
        and(eq(pullRequests.status, "opening"), lt(pullRequests.approvedAt, OPENING_TIMEOUT)),
      ),
    })
    .returning();
  if (claimed) return { status: "claimed", finding: { ...finding, diagnosis, fix } };

  const [pull] = await db.select().from(pullRequests).where(eq(pullRequests.findingId, findingId));
  if (pull?.status === "open" && pull.number && pull.url) {
    return { status: "open", number: pull.number, url: pull.url };
  }
  return { status: "busy" };
}

export async function finishApproval(
  db: Database,
  findingId: string,
  result: { number: number; url: string } | { error: string },
) {
  const values =
    "error" in result
      ? { status: "failed" as const, error: clean(result.error).slice(0, MAX_ERROR) }
      : { status: "open" as const, ...result };
  await db.update(pullRequests).set(values).where(eq(pullRequests.findingId, findingId));
}

// ---- The worker's side ----

/**
 * Takes the oldest queued run. `for update skip locked` makes workers that ask at the
 * same moment pass over each other's row, so a run is never handed out twice.
 */
export async function claimRun(db: Database, workerId: string) {
  const next = db
    .select({ id: runs.id })
    .from(runs)
    .where(eq(runs.status, "queued"))
    .orderBy(asc(runs.createdAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [run] = await db
    .update(runs)
    .set({ status: "running", workerId, startedAt: sql`now()`, heartbeatAt: sql`now()` })
    .where(eq(runs.id, sql`(${next})`))
    .returning();
  if (!run) return undefined;
  const [project] = await db.select().from(projects).where(eq(projects.id, run.projectId));
  return { run, project };
}

/** True while this worker still owns the run. */
const ownedBy = (runId: string, workerId: string) =>
  and(eq(runs.id, runId), eq(runs.workerId, workerId), eq(runs.status, "running"));

/** Shows the run is alive, and tells the worker whether it should go on. */
export async function heartbeat(
  db: Database,
  runId: string,
  workerId: string,
): Promise<"continue" | "cancel" | "lost"> {
  const [run] = await db
    .update(runs)
    .set({ heartbeatAt: sql`now()` })
    .where(ownedBy(runId, workerId))
    .returning({ cancelRequested: runs.cancelRequested });
  if (!run) return "lost";
  return run.cancelRequested ? "cancel" : "continue";
}

export type Outcome =
  | { status: "completed"; stats: RunStats; truncated: boolean; ai?: AiStats }
  | { status: "failed"; error: string }
  | { status: "cancelled" };

/** Saves the result, unless the run was given up on in the meantime. */
export async function finishRun(db: Database, runId: string, workerId: string, outcome: Outcome) {
  const values = clean(outcome);
  if (values.status === "failed") values.error = values.error.slice(0, MAX_ERROR);
  await db
    .update(runs)
    .set({ ...values, finishedAt: sql`now()` })
    .where(ownedBy(runId, workerId));
}

/** Fails runs whose worker crashed, so they don't look busy forever. */
export async function failStaleRuns(db: Database): Promise<number> {
  const stale = await db
    .update(runs)
    .set({
      status: "failed",
      error: "The worker stopped before this run finished. Start a new run to try again.",
      finishedAt: sql`now()`,
    })
    .where(
      and(
        eq(runs.status, "running"),
        or(lt(runs.heartbeatAt, STALE_AFTER), sql`${runs.heartbeatAt} is null`),
      ),
    )
    .returning({ id: runs.id });
  return stale.length;
}

export async function addEvent(db: Database, runId: string, message: string) {
  await db.insert(runEvents).values({ runId, message: clean(message) });
}

export async function addFinding(
  db: Database,
  runId: string,
  finding: Finding,
  screenshot?: Uint8Array,
) {
  await db.transaction(async (tx) => {
    const { id: label, screenshot: _file, ...values } = clean(finding);
    const [saved] = await tx
      .insert(findings)
      .values({ runId, label, ...values })
      .returning({ id: findings.id });
    if (screenshot) {
      await tx
        .insert(evidence)
        .values({ runId, findingId: saved.id, kind: "screenshot", data: screenshot });
    }
  });
}

export async function saveDiagnosis(
  db: Database,
  runId: string,
  label: string,
  diagnosis: Diagnosis,
) {
  await db
    .update(findings)
    .set({ diagnosis: clean(diagnosis) })
    .where(and(eq(findings.runId, runId), eq(findings.label, label)));
}

export async function saveFix(db: Database, runId: string, label: string, fix: Fix) {
  await db
    .update(findings)
    .set({ fix: clean(fix) })
    .where(and(eq(findings.runId, runId), eq(findings.label, label)));
}

export async function addServerLog(db: Database, runId: string, log: string) {
  await db
    .insert(evidence)
    .values({ runId, kind: "server-log", data: new TextEncoder().encode(log) });
}

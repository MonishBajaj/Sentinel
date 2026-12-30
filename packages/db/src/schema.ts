import type { FindingKind, Judgment, Step } from "@sentinel/crawler";
import type { Diagnosis } from "@sentinel/diagnosis/types";
import type { Fix } from "@sentinel/fixer/types";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Uint8Array }>({ dataType: () => "bytea" });
const time = (name: string) => timestamp(name, { withTimezone: true });

export const runStatus = pgEnum("run_status", [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

/** An app to test: either a folder to run in the sandbox, or a site already running locally. */
export const projects = pgTable(
  "projects",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    appPath: text("app_path"),
    url: text(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [check("projects_one_target", sql`num_nonnulls(${table.appPath}, ${table.url}) = 1`)],
);

export interface RunStats {
  pages: number;
  actions: number;
  states: number;
  durationMs: number;
}

/** How the AI's part of a run went. */
export interface AiStats {
  model: string;
  budgetUsd: number;
  /** Exploring, diagnosing and fixing together. Estimated from token counts and list prices. */
  costUsd: number;
  turns: number;
  rejected: number;
  stopped: "finished" | "budget" | "turn-limit" | "refused" | "error";
  error?: string;
  summary: string;
}

/** One crawl of a project. This table is also the job queue: workers claim queued rows. */
export const runs = pgTable(
  "runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: runStatus().notNull().default("queued"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    workerId: text("worker_id"),
    heartbeatAt: time("heartbeat_at"),
    stats: jsonb().$type<RunStats>(),
    /** Empty if the AI was off. */
    ai: jsonb().$type<AiStats>(),
    truncated: boolean().notNull().default(false),
    error: text(),
    createdAt: time("created_at").notNull().defaultNow(),
    startedAt: time("started_at"),
    finishedAt: time("finished_at"),
  },
  (table) => [
    index("runs_queue").on(table.status, table.createdAt),
    // The database refuses a second active run, so a double click can't start two.
    uniqueIndex("runs_one_active")
      .on(table.projectId)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);

export const runEvents = pgTable(
  "run_events",
  {
    id: serial().primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    message: text().notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (table) => [index("run_events_run").on(table.runId)],
);

export const findings = pgTable(
  "findings",
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    /** Label within the run, such as F-1. */
    label: text().notNull(),
    kind: text().$type<FindingKind>().notNull(),
    target: text().notNull(),
    message: text().notNull(),
    stack: text(),
    page: text().notNull(),
    steps: jsonb().$type<Step[]>().notNull(),
    instructions: jsonb().$type<string[]>().notNull(),
    reproduced: integer().notNull(),
    attempts: integer().notNull(),
    status: text().$type<"confirmed" | "flaky">().notNull(),
    judgment: jsonb().$type<Judgment>(),
    diagnosis: jsonb().$type<Diagnosis>(),
    fix: jsonb().$type<Fix>(),
  },
  (table) => [uniqueIndex("findings_label").on(table.runId, table.label)],
);

/**
 * One row per approved fix. The unique key makes sure that approving twice, for example with
 * a double click, can't open two pull requests.
 */
export const pullRequests = pgTable("pull_requests", {
  findingId: uuid("finding_id")
    .primaryKey()
    .references(() => findings.id, { onDelete: "cascade" }),
  /** Such as "owner/name". */
  repo: text().notNull(),
  status: text().$type<"opening" | "open" | "failed">().notNull(),
  number: integer(),
  url: text(),
  error: text(),
  approvedAt: time("approved_at").notNull().defaultNow(),
});

export type EvidenceKind = "screenshot" | "server-log";

/** Files behind a run or finding. Kept in Postgres so the worker needs no shared disk. */
export const evidence = pgTable(
  "evidence",
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    findingId: uuid("finding_id").references(() => findings.id, { onDelete: "cascade" }),
    kind: text().$type<EvidenceKind>().notNull(),
    data: bytea().notNull(),
  },
  (table) => [index("evidence_run").on(table.runId)],
);

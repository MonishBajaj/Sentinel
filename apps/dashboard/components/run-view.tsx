"use client";

import type { RunSnapshot } from "@sentinel/db";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { cancel } from "@/app/actions";
import { count, formatDuration, isActive } from "@/lib/format";
import type { GitHubTarget } from "@/lib/github";
import { FindingCard } from "./finding-card";
import { Status } from "./status";

/** Keeps a run up to date for as long as it's active. */
function useLiveRun(initial: RunSnapshot) {
  const [run, setRun] = useState(initial);
  const [connected, setConnected] = useState(true);
  const active = isActive(run.status);

  useEffect(() => {
    if (!active) return;
    const source = new EventSource(`/api/runs/${initial.id}/events`);
    source.onopen = () => setConnected(true);
    source.onmessage = (event) => {
      setConnected(true);
      setRun(JSON.parse(event.data));
    };
    source.onerror = () => setConnected(false);
    return () => source.close();
  }, [active, initial.id]);

  return { run, active, connected };
}

function summary(run: RunSnapshot): string {
  const problems =
    run.findings.length === 0 ? "No problems found" : count(run.findings.length, "problem");
  if (!run.stats) return problems;
  const { pages, actions, durationMs } = run.stats;
  return `${problems} across ${count(pages, "page")} and ${count(actions, "action")} in ${formatDuration(durationMs)}`;
}

const AI_STOPPED: Record<NonNullable<RunSnapshot["ai"]>["stopped"], string> = {
  finished: "It covered everything it set out to.",
  budget: "It ran out of budget before it finished, so it may have missed problems.",
  "turn-limit": "It reached its turn limit before it finished, so it may have missed problems.",
  refused: "The model declined to go on, so it may have missed problems.",
  error: "It broke off before it finished, so it may have missed problems.",
};

function AiSummary({ ai }: { ai: NonNullable<RunSnapshot["ai"]> }) {
  return (
    <section aria-labelledby="ai-title" className="mb-8">
      <h2 id="ai-title" className="mb-3 text-base">
        AI explorer
      </h2>
      <div className="grid gap-2 text-sm">
        <p className={ai.stopped === "finished" ? "" : "text-warn"}>{AI_STOPPED[ai.stopped]}</p>
        {ai.error && <p className="text-bad">{ai.error}</p>}
        {ai.summary && <p className="whitespace-pre-wrap">{ai.summary}</p>}
        <p className="text-muted">
          {count(ai.turns, "turn")}. The run used about ${ai.costUsd.toFixed(2)} of its $
          {ai.budgetUsd.toFixed(2)} budget.
        </p>
      </div>
    </section>
  );
}

export function RunView({ initial, github }: { initial: RunSnapshot; github: GitHubTarget }) {
  const { run, active, connected } = useLiveRun(initial);
  const [cancelling, startCancel] = useTransition();

  return (
    <>
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1>
              <Link href={`/projects/${run.project.id}`} className="hover:underline">
                {run.project.name}
              </Link>
            </h1>
            <Status value={run.status} />
          </div>
          <p className="mt-1 text-muted" role="status">
            {active
              ? run.status === "queued"
                ? "Waiting for a worker. If nothing happens, check that the worker is running."
                : "Testing now. Problems appear here as they are confirmed."
              : run.status === "completed"
                ? summary(run)
                : `Stopped early with ${count(run.findings.length, "problem")} found`}
          </p>
          {active && !connected && (
            <p className="mt-1 text-sm text-warn">Connection lost. Trying to reconnect.</p>
          )}
        </div>
        {active && (
          <button
            type="button"
            disabled={cancelling || run.cancelRequested}
            onClick={() => startCancel(() => cancel(run.id))}
            className="cursor-pointer rounded-md border border-line bg-panel px-3.5 py-2 text-sm font-medium hover:border-muted disabled:cursor-default disabled:opacity-60"
          >
            {cancelling || run.cancelRequested ? "Cancelling" : "Cancel run"}
          </button>
        )}
      </div>

      {run.error && (
        <pre className="mb-8 max-h-80 overflow-auto rounded-lg bg-bad-soft p-4 text-sm whitespace-pre-wrap text-bad">
          {run.error}
        </pre>
      )}
      {run.truncated && (
        <p className="mb-8 rounded-lg bg-warn-soft p-4 text-sm text-warn">
          This run reached its limit, so parts of the app weren&apos;t explored.
        </p>
      )}

      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <section aria-label="Problems" className="grid grid-cols-[minmax(0,1fr)] gap-4">
          {run.findings.map((finding) => (
            <FindingCard key={finding.id} finding={finding} github={github} />
          ))}
          {run.findings.length === 0 && (
            <p className="rounded-lg border border-dashed border-line p-8 text-center text-muted">
              {active
                ? "Nothing confirmed yet"
                : run.status === "completed"
                  ? run.ai
                    ? "Neither the crawler nor the AI explorer confirmed a problem. That doesn't prove there are none."
                    : "Nothing crashed, returned an error or failed to load. Bugs that show no error can still be there."
                  : "Nothing was confirmed before the run stopped"}
            </p>
          )}
        </section>

        <div>
          {run.ai && <AiSummary ai={run.ai} />}
          <section aria-labelledby="log-title">
            <h2 id="log-title" className="mb-3 text-base">
              Progress
            </h2>
            <ol className="grid gap-2 text-sm">
              {run.events.map((event) => (
                <li key={event.id} className="flex gap-3">
                  <span className="w-9 shrink-0 text-right text-muted tabular-nums">
                    {Math.round(event.seconds)}s
                  </span>
                  <span className="min-w-0 wrap-break-word">{event.message}</span>
                </li>
              ))}
            </ol>
            {run.serverLogId && (
              <a
                href={`/api/evidence/${run.serverLogId}`}
                target="_blank"
                className="mt-4 inline-block text-sm text-accent underline"
              >
                Open the app&apos;s server log
              </a>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

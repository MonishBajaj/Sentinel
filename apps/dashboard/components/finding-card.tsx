import type { RunSnapshot } from "@sentinel/db";
import { Status } from "./status";

type Finding = RunSnapshot["findings"][number];

const KINDS: Record<Finding["kind"], string> = {
  "uncaught-exception": "Page crash",
  "http-5xx": "Server error",
  "console-error": "Browser error",
  "broken-link": "Broken link",
};

export function FindingCard({ finding }: { finding: Finding }) {
  const screenshot = finding.screenshotId && `/api/evidence/${finding.screenshotId}`;
  return (
    <article className="rounded-lg border border-line bg-panel p-5">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span className="tabular-nums">{finding.label}</span>
        <span>{KINDS[finding.kind]}</span>
        <Status value={finding.status} />
        <span>
          Seen in {finding.reproduced} of {finding.attempts} replays
        </span>
      </div>
      <h2 className="mb-4 font-mono text-base font-medium wrap-anywhere">
        {finding.message.split("\n")[0].slice(0, 300)}
      </h2>

      <div className="flex flex-wrap gap-6">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="mb-1.5 text-sm font-medium">Steps to reproduce</h3>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {finding.instructions.map((text, index) => (
              <li key={index} className="wrap-anywhere">
                {text}
              </li>
            ))}
          </ol>
          {finding.stack && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-accent">Stack trace</summary>
              <pre className="mt-2 max-h-60 overflow-auto rounded bg-page p-3 text-xs">
                {finding.stack}
              </pre>
            </details>
          )}
        </div>
        {screenshot && (
          <a href={screenshot} target="_blank" className="w-full shrink-0 sm:w-56">
            <img
              src={screenshot}
              alt={`Screenshot of ${finding.page} when the problem happened`}
              className="aspect-video w-full rounded border border-line object-cover object-top"
            />
          </a>
        )}
      </div>
    </article>
  );
}

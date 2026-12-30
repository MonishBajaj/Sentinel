import type { RunSnapshot } from "@sentinel/db";
import { count } from "@/lib/format";
import type { GitHubTarget } from "@/lib/github";
import { Approval } from "./approval";
import { Status } from "./status";

type Finding = RunSnapshot["findings"][number];

const KINDS: Record<Finding["kind"], string> = {
  "uncaught-exception": "Page crash",
  "http-5xx": "Server error",
  "console-error": "Browser error",
  "broken-link": "Broken link",
  "wrong-behavior": "Wrong behavior",
};

function Reasoning({ judgment }: { judgment: NonNullable<Finding["judgment"]> }) {
  return (
    <div className="mb-5 text-sm">
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)] [&_dt]:font-medium">
        <dt>Expected</dt>
        <dd>{judgment.expected}</dd>
        <dt>Actual</dt>
        <dd>{judgment.actual}</dd>
        <dt>Why</dt>
        <dd>
          {judgment.basis}
          {judgment.quote && (
            <>
              {" "}
              The site says: <q>{judgment.quote}</q>
            </>
          )}
        </dd>
        <dt>Seen on the page</dt>
        <dd className="font-mono wrap-anywhere">{judgment.evidence.join(", ")}</dd>
        {judgment.absent.length > 0 && (
          <>
            <dt>Missing from it</dt>
            <dd className="font-mono wrap-anywhere">{judgment.absent.join(", ")}</dd>
          </>
        )}
      </dl>
      <p className="mt-3 text-muted">
        AI found this. The replays confirm what the page shows, but you decide whether it&apos;s
        wrong.
      </p>
    </div>
  );
}

function lineStyle(line: string): string {
  if (/^(diff |--- |\+\+\+ |@@)/.test(line)) return "text-muted";
  if (line.startsWith("+")) return "bg-good-soft";
  if (line.startsWith("-")) return "bg-bad-soft";
  return "";
}

function Fix({ fix }: { fix: NonNullable<Finding["fix"]> }) {
  if (fix.status === "none") {
    return (
      <section className="mt-5 border-t border-line pt-4 text-sm">
        <h3 className="mb-1.5 font-medium">No fix to show</h3>
        <p className="whitespace-pre-wrap wrap-anywhere text-muted">{fix.reason}</p>
      </section>
    );
  }
  const { summary, explanation, patch, proof } = fix;
  const { runs, tests, crawl } = proof;
  return (
    <section className="mt-5 border-t border-line pt-4 text-sm">
      <h3 className="mb-1.5 font-medium">Proposed fix</h3>
      <p className="font-medium">{summary}</p>
      {explanation && <p className="mt-1.5 whitespace-pre-wrap">{explanation}</p>}
      <pre className="mt-3 max-h-96 overflow-auto rounded bg-page py-3 text-xs">
        <code className="block w-max min-w-full">
          {patch
            .trimEnd()
            .split("\n")
            .map((line, index) => (
              <span key={index} className={`block px-3 ${lineStyle(line)}`}>
                {line || " "}
              </span>
            ))}
        </code>
      </pre>
      <h4 className="mt-4 mb-1 font-medium">Checked on a copy of the app</h4>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          The test failed {runs} of {runs} times without the fix, and passed {runs} of {runs} times
          with it.
        </li>
        {tests && (
          <li>
            {tests.passed} of {tests.total} of the app&apos;s own tests pass.
            {tests.passed < tests.total && " The others already failed before."}
          </li>
        )}
        <li>
          A crawl of {count(crawl.pages, "page")} and {count(crawl.actions, "action")} found no new
          problems.
        </li>
      </ul>
      <p className="mt-3 text-muted">
        AI wrote this. The checks can&apos;t tell whether it&apos;s the change you want, so review
        it first. Your own files haven&apos;t been changed.
      </p>
    </section>
  );
}

function Diagnosis({
  diagnosis,
  proven,
}: {
  diagnosis: NonNullable<Finding["diagnosis"]>;
  proven: boolean;
}) {
  if (diagnosis.status === "unexplained") {
    return (
      <section className="mt-5 border-t border-line pt-4 text-sm">
        <h3 className="mb-1.5 font-medium">No cause found</h3>
        <p className="whitespace-pre-wrap text-muted">{diagnosis.reason}</p>
      </section>
    );
  }
  const { summary, explanation, causes, test } = diagnosis;
  return (
    <section className="mt-5 border-t border-line pt-4 text-sm">
      <h3 className="mb-1.5 font-medium">Likely cause</h3>
      <p className="font-medium">{summary}</p>
      {explanation && <p className="mt-1.5 whitespace-pre-wrap">{explanation}</p>}
      {causes.map(({ file, startLine, endLine, code }) => (
        <figure key={`${file}:${startLine}`} className="mt-3">
          <figcaption className="mb-1 font-mono text-xs text-muted wrap-anywhere">
            {file}:{startLine}
            {endLine > startLine && `-${endLine}`}
          </figcaption>
          <pre className="overflow-x-auto rounded bg-page p-3 text-xs">{code}</pre>
        </figure>
      ))}
      <details className="mt-4">
        <summary className="cursor-pointer text-accent">
          Test that fails because of this ({test.runs} of {test.runs} runs)
        </summary>
        <pre className="mt-2 max-h-96 overflow-auto rounded bg-page p-3 text-xs">{test.source}</pre>
        <h4 className="mt-3 mb-1 font-medium">What it says now</h4>
        <pre className="max-h-60 overflow-auto rounded bg-page p-3 text-xs">{test.failure}</pre>
      </details>
      <p className="mt-3 text-muted">
        {proven
          ? "AI wrote this. The fix below makes the test pass."
          : "AI wrote this. The test really fails, but the cause isn't proven until a fix makes it pass."}
      </p>
    </section>
  );
}

export function FindingCard({ finding, github }: { finding: Finding; github: GitHubTarget }) {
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
      <h2
        className={`mb-4 text-base font-medium wrap-anywhere ${finding.judgment ? "" : "font-mono"}`}
      >
        {finding.message.split("\n")[0].slice(0, 300)}
      </h2>

      {finding.judgment && <Reasoning judgment={finding.judgment} />}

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
      {finding.diagnosis && (
        <Diagnosis diagnosis={finding.diagnosis} proven={finding.fix?.status === "verified"} />
      )}
      {finding.fix && <Fix fix={finding.fix} />}
      {finding.fix?.status === "verified" && (
        <Approval findingId={finding.id} pullRequest={finding.pullRequest} github={github} />
      )}
    </article>
  );
}

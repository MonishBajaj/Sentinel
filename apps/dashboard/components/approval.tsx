"use client";

import type { RunSnapshot } from "@sentinel/db";
import Link from "next/link";
import { useActionState } from "react";
import { approve, type ApprovalState } from "@/app/actions";
import type { GitHubTarget } from "@/lib/github";
import { SubmitButton } from "./submit-button";

type PullRequest = RunSnapshot["findings"][number]["pullRequest"];

function initialState(pull: PullRequest): ApprovalState {
  if (pull?.status === "open" && pull.number && pull.url) {
    return { pullRequest: { number: pull.number, url: pull.url } };
  }
  return pull?.error ? { error: pull.error } : {};
}

export function Approval({
  findingId,
  pullRequest,
  github,
}: {
  findingId: string;
  pullRequest: PullRequest;
  github: GitHubTarget;
}) {
  const [state, action] = useActionState(
    approve.bind(null, findingId, github.repo ?? ""),
    initialState(pullRequest),
  );

  return (
    <section className="mt-5 border-t border-line pt-4 text-sm">
      <h3 className="mb-1.5 font-medium">Your decision</h3>
      {state.pullRequest ? (
        <p>
          You approved this fix.{" "}
          <a
            href={state.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            className="text-accent underline"
          >
            Pull request #{state.pullRequest.number}
          </a>{" "}
          is on GitHub.
        </p>
      ) : !github.repo ? (
        <p className="text-muted">
          This folder&apos;s git remote isn&apos;t on GitHub, so Sentinel can&apos;t open a pull
          request.
        </p>
      ) : !github.connected ? (
        <p>
          <Link href="/github" className="text-accent underline">
            Connect GitHub
          </Link>{" "}
          to turn this fix into a pull request.
        </p>
      ) : (
        <form action={action} className="grid justify-items-start gap-3">
          <p>
            This opens a pull request on <strong className="font-medium">{github.repo}</strong>
            {github.author && <>, with a commit by {github.author}</>}. Nothing is merged until you
            do that on GitHub.
          </p>
          {state.error && (
            <p role="alert" className="wrap-anywhere text-bad">
              {state.error}
            </p>
          )}
          <SubmitButton>Approve and open pull request</SubmitButton>
        </form>
      )}
    </section>
  );
}

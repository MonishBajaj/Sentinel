import { checkConnection, readApp, readLocalRepo, type Connection } from "@sentinel/github";
import type { Metadata } from "next";
import { connection } from "next/server";
import { RegisterButton } from "@/components/register-button";
import { PRIMARY } from "@/components/submit-button";
import { REPO_DIR } from "@/lib/github";

export const metadata: Metadata = { title: "GitHub" };

const PROBLEMS: Record<string, string> = {
  state: "GitHub's answer didn't match a request from this browser, so it was ignored. Try again.",
  code: "GitHub didn't hand over the new app. The link may have expired. Try again.",
};

function Content({ name, status }: { name: string; status: Connection }) {
  switch (status.state) {
    case "ready":
      return (
        <p>
          <span className="font-medium">Connected to {name}.</span> When you approve a fix, Sentinel
          opens a pull request there.
        </p>
      );
    case "not-installed":
      return (
        <>
          <p>
            Your GitHub App exists. Now give it access to {name}. On GitHub, choose{" "}
            <strong className="font-medium">Only select repositories</strong> and pick that one.
          </p>
          <div>
            <a href={status.installUrl} className={`inline-block ${PRIMARY}`}>
              Install it on {name}
            </a>
          </div>
        </>
      );
    default:
      return (
        <>
          {status.state === "rejected" && (
            <p className="text-bad">
              GitHub doesn&apos;t accept the saved app any more. It may have been deleted. Create a
              new one to go on.
            </p>
          )}
          <p>
            Sentinel uses a GitHub App of your own to open pull requests on {name}. It can change
            code on branches and open pull requests, but not change workflows or settings.
          </p>
          <p>
            The button takes you to GitHub, where you confirm the app. Its key is then saved on this
            computer, outside your repository.
          </p>
          <div>
            <RegisterButton />
          </div>
        </>
      );
  }
}

export default async function GitHubPage({
  searchParams,
}: {
  searchParams: Promise<{ problem?: string }>;
}) {
  await connection();
  const { problem = "" } = await searchParams;
  const { repo } = await readLocalRepo(REPO_DIR);
  let status: Connection | undefined;
  let failure = Object.hasOwn(PROBLEMS, problem) ? PROBLEMS[problem] : undefined;
  if (repo) {
    try {
      status = await checkConnection(await readApp(), repo);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  }

  return (
    <div className="max-w-2xl">
      <h1 className="mb-5">GitHub</h1>
      <div className="grid gap-4">
        {failure && (
          <p role="alert" className="text-bad">
            {failure}
          </p>
        )}
        {!repo && (
          <p>
            Sentinel is running in a folder whose git remote isn&apos;t on GitHub, so it can&apos;t
            open pull requests. You can still run <code>pnpm crawl</code> to save fixes as patches.
          </p>
        )}
        {repo && status && <Content name={`${repo.owner}/${repo.name}`} status={status} />}
      </div>
    </div>
  );
}

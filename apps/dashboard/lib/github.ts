import path from "node:path";
import { readApp, readLocalRepo } from "@sentinel/github";

/** The same folder as in the worker. Fixes and their file names belong to it. */
export const REPO_DIR =
  process.env.SENTINEL_REPO_DIR ?? path.join(/* turbopackIgnore: true */ process.cwd(), "../..");

export const STATE_COOKIE = "sentinel-github-state";

/** What approving a fix would do. Read from this computer, without asking GitHub. */
export interface GitHubTarget {
  repo: string | null;
  connected: boolean;
  author: string | null;
}

export async function getGitHubTarget(): Promise<GitHubTarget> {
  const [app, { repo, author }] = await Promise.all([readApp(), readLocalRepo(REPO_DIR)]);
  return {
    repo: repo ? `${repo.owner}/${repo.name}` : null,
    connected: app !== undefined,
    author: author ? `${author.name} <${author.email}>` : null,
  };
}

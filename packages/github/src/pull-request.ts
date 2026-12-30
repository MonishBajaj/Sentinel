import path from "node:path";
import { applyPatch, parsePatch } from "diff";
import { call, GitHubError, type Request } from "./api.ts";
import { createToken, type App } from "./app.ts";
import type { LocalRepo, Repo } from "./repo.ts";
import { commitMessage, description, title, type Proposal } from "./text.ts";

export interface PullRequest {
  number: number;
  url: string;
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

type Api = <T>(path: string, request?: Request) => Promise<T>;

/** Finds a file in a commit, folder by folder, because big repositories don't fit in one answer. */
async function findFile(api: Api, root: string, file: string): Promise<TreeEntry | undefined> {
  let tree = root;
  const parts = file.split("/");
  for (const [index, part] of parts.entries()) {
    const { tree: entries } = await api<{ tree: TreeEntry[] }>(`/git/trees/${tree}`);
    const entry = entries.find((candidate) => candidate.path === part);
    if (index === parts.length - 1) return entry?.type === "blob" ? entry : undefined;
    if (entry?.type !== "tree") return undefined;
    tree = entry.sha;
  }
}

/**
 * Applies the fix to the files on GitHub. They have to be the very files it was checked
 * with, or the checks would say nothing about the result.
 */
async function changedFiles(api: Api, tree: string, prefix: string, { fix }: Proposal) {
  const patches = parsePatch(fix.patch);
  if (!fix.originals || patches.length !== fix.files.length) {
    throw new Error("This fix is from an older version of Sentinel. Start a new run to redo it.");
  }
  return Promise.all(
    fix.files.map(async (file, index) => {
      const name = path.posix.join(prefix, file);
      const entry = await findFile(api, tree, name);
      if (entry?.sha !== fix.originals![file]) {
        throw new Error(
          `${name} isn't the same on GitHub as in the version that was tested. Push or pull so that both match, and start a new run.`,
        );
      }
      const blob = await api<{ content: string }>(`/git/blobs/${entry.sha}`);
      const before = Buffer.from(blob.content, "base64").toString("utf8");
      const content = applyPatch(before, patches[index], { autoConvertLineEndings: false });
      if (content === false) throw new Error(`The fix doesn't fit ${name}.`);
      return { path: name, mode: entry.mode, type: "blob", content };
    }),
  );
}

/**
 * Puts an approved fix on a new branch and opens a pull request. Never changes an existing
 * branch and never merges. Doing it again returns the same pull request.
 */
export async function openPullRequest(
  app: App,
  { prefix, author }: LocalRepo,
  repo: Repo,
  proposal: Proposal,
): Promise<PullRequest> {
  const token = await createToken(app, repo);
  const api: Api = (route, request) =>
    call(`/repos/${repo.owner}/${repo.name}${route}`, { ...request, token });
  const { finding } = proposal;
  const branch = `sentinel/${finding.label.toLowerCase()}-${finding.id.slice(0, 8)}`;

  const [existing] = await api<{ number: number; html_url: string }[]>(
    `/pulls?state=all&head=${encodeURIComponent(`${repo.owner}:${branch}`)}`,
  );
  if (existing) return { number: existing.number, url: existing.html_url };

  const { default_branch: base } = await api<{ default_branch: string }>("");
  const { object: head } = await api<{ object: { sha: string } }>(`/git/ref/heads/${base}`);
  const parent = await api<{ tree: { sha: string } }>(`/git/commits/${head.sha}`);
  const files = await changedFiles(api, parent.tree.sha, prefix, proposal);

  const tree = await api<{ sha: string }>("/git/trees", {
    method: "POST",
    body: { base_tree: parent.tree.sha, tree: files },
  });
  const commit = await api<{ sha: string }>("/git/commits", {
    method: "POST",
    // The person who approved the change is its author, as with any commit made here.
    body: { message: commitMessage(proposal), tree: tree.sha, parents: [head.sha], author },
  });
  try {
    await api("/git/refs", {
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha: commit.sha },
    });
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 422) throw error;
    // Left over from an attempt that was cut off. Only used if it holds the same code.
    const { object } = await api<{ object: { sha: string } }>(`/git/ref/heads/${branch}`);
    const left = await api<{ tree: { sha: string } }>(`/git/commits/${object.sha}`);
    if (left.tree.sha !== tree.sha) {
      throw new Error(`GitHub already has a different branch called ${branch}. Delete it first.`);
    }
  }
  const opened = await api<{ number: number; html_url: string }>("/pulls", {
    method: "POST",
    body: { title: title(proposal), head: branch, base, body: description(proposal) },
  });
  return { number: opened.number, url: opened.html_url };
}

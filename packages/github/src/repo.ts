import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface Repo {
  owner: string;
  name: string;
}

export interface LocalRepo {
  /** Undefined if `origin` isn't on GitHub. */
  repo?: Repo;
  /** Where the folder is within the repository, such as "" or "web/". */
  prefix: string;
  /** Who git commits as here. */
  author?: { name: string; email: string };
}

/** Understands the https and ssh forms of a GitHub address. */
export function parseRemote(remote: string): Repo | undefined {
  const match =
    /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      remote.trim(),
    );
  return match ? { owner: match[1], name: match[2] } : undefined;
}

export async function readLocalRepo(dir: string): Promise<LocalRepo> {
  const git = async (...args: string[]) => {
    try {
      return (await promisify(execFile)("git", args, { cwd: dir })).stdout.trim();
    } catch {
      return "";
    }
  };
  const [remote, prefix, name, email] = await Promise.all([
    git("config", "--get", "remote.origin.url"),
    git("rev-parse", "--show-prefix"),
    git("config", "--get", "user.name"),
    git("config", "--get", "user.email"),
  ]);
  return {
    repo: parseRemote(remote),
    prefix,
    author: name && email ? { name, email } : undefined,
  };
}

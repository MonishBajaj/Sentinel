import { createSign } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { call, GitHubError, webUrl } from "./api.ts";
import type { Repo } from "./repo.ts";

/** The user's own GitHub App. Everyone who runs Sentinel registers one, so no key is shared. */
export interface App {
  id: number;
  slug: string;
  /** Private key. Stays on this computer. */
  pem: string;
}

/** All that a pull request needs. In particular, the app can't touch workflows or settings. */
const PERMISSIONS = { contents: "write", pull_requests: "write" };
const MAX_APP_NAME = 34;

/** Outside every repository, so the key can't be committed or copied into a sandbox. */
function configFile(): string {
  const dir = process.env.SENTINEL_CONFIG_DIR ?? path.join(homedir(), ".config", "sentinel");
  return path.join(dir, "github-app.json");
}

export async function readApp(): Promise<App | undefined> {
  const text = await readFile(configFile(), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  return text === undefined ? undefined : JSON.parse(text);
}

async function saveApp(app: App) {
  const file = configFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Renaming is atomic, so a crash can't leave half a key.
  const draft = `${file}.${process.pid}.tmp`;
  await writeFile(draft, JSON.stringify(app), { mode: 0o600 });
  await rename(draft, file);
}

/** Where to send the user to register their app, and the settings to send along. */
export async function registration(repo: Repo, dashboard: string, state: string) {
  const account = await call<{ type: string }>(`/users/${repo.owner}`).catch(() => undefined);
  const settings =
    account?.type === "Organization"
      ? `/organizations/${repo.owner}/settings/apps/new`
      : "/settings/apps/new";
  const manifest = {
    name: `Sentinel for ${repo.owner}`.slice(0, MAX_APP_NAME).trim(),
    url: `https://github.com/${repo.owner}/${repo.name}`,
    description: "Opens pull requests for fixes that were approved in Sentinel.",
    redirect_url: `${dashboard}/github/callback`,
    setup_url: `${dashboard}/github`,
    public: false,
    default_permissions: PERMISSIONS,
    default_events: [],
  };
  return { url: `${webUrl()}${settings}?state=${state}`, manifest: JSON.stringify(manifest) };
}

/** Trades the code that GitHub sends back for the new app's key, and saves it. */
export async function finishRegistration(code: string) {
  const app = await call<App>(`/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
  });
  // The answer holds more secrets. They aren't needed, so they aren't kept.
  await saveApp({ id: app.id, slug: app.slug, pem: app.pem });
}

export function createJwt(app: App, now = Date.now()): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const seconds = Math.floor(now / 1000);
  // Backdated by a minute, as GitHub advises, in case this computer's clock is ahead.
  const claims = { iss: String(app.id), iat: seconds - 60, exp: seconds + 300 };
  const content = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  return `${content}.${createSign("RSA-SHA256").update(content).sign(app.pem, "base64url")}`;
}

export type Connection =
  | { state: "disconnected" | "rejected" }
  | { state: "not-installed"; installUrl: string }
  | { state: "ready"; installation: number };

export async function checkConnection(app: App | undefined, repo: Repo): Promise<Connection> {
  if (!app) return { state: "disconnected" };
  try {
    const { id } = await call<{ id: number }>(`/repos/${repo.owner}/${repo.name}/installation`, {
      token: createJwt(app),
    });
    return { state: "ready", installation: id };
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    // The app was deleted on GitHub, or its key was.
    if (error.status === 401) return { state: "rejected" };
    if (error.status !== 404) throw error;
    return {
      state: "not-installed",
      installUrl: `${webUrl()}/apps/${app.slug}/installations/new`,
    };
  }
}

/** A token for this one repository. It expires after an hour and is never stored. */
export async function createToken(app: App, repo: Repo): Promise<string> {
  const connection = await checkConnection(app, repo);
  if (connection.state !== "ready") {
    throw new Error(
      connection.state === "not-installed"
        ? `The GitHub App isn't installed on ${repo.owner}/${repo.name}. Open the GitHub page to install it.`
        : "GitHub doesn't accept the app's key any more. Open the GitHub page to connect again.",
    );
  }
  const { token } = await call<{ token: string }>(
    `/app/installations/${connection.installation}/access_tokens`,
    {
      method: "POST",
      token: createJwt(app),
      body: { repositories: [repo.name], permissions: PERMISSIONS },
    },
  );
  return token;
}

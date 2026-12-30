const TIMEOUT_MS = 20_000;

/** Both can be changed for tests. */
export const apiUrl = () => process.env.SENTINEL_GITHUB_API ?? "https://api.github.com";
export const webUrl = () => process.env.SENTINEL_GITHUB_URL ?? "https://github.com";

export class GitHubError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface Request {
  method?: "GET" | "POST";
  /** A JWT or an installation token. */
  token?: string;
  body?: unknown;
}

/** Calls GitHub's REST API. The token never ends up in an error message. */
export async function call<T>(
  path: string,
  { method = "GET", token, body }: Request = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl() + path, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "sentinel",
        "X-GitHub-Api-Version": "2026-03-10",
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new GitHubError("Couldn't reach GitHub. Check your connection and try again.", 0);
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const reason = (answer as { message?: unknown } | undefined)?.message;
    throw new GitHubError(
      `GitHub answered ${response.status}${typeof reason === "string" ? `: ${reason}` : "."}`,
      response.status,
    );
  }
  return answer as T;
}

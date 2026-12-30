import { execFileSync } from "node:child_process";
import { createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

export interface FakePull {
  number: number;
  title: string;
  head: string;
  base: string;
  body: string;
  html_url: string;
}

class Failure extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Stands in for GitHub in tests. Commits, trees and branches are kept in a real git
 * repository, so what Sentinel sends has to be right for git and not just for this file.
 */
export async function startFakeGitHub(
  repo: string,
  files: Record<string, string>,
  { port = 0, installed = true } = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), "fake-github-"));
  const identity = {
    GIT_AUTHOR_NAME: "sentinel[bot]",
    GIT_AUTHOR_EMAIL: "bot@example.com",
    GIT_COMMITTER_NAME: "sentinel[bot]",
    GIT_COMMITTER_EMAIL: "bot@example.com",
  };
  const git = (args: string[], input?: string, env = {}) =>
    execFileSync("git", args, {
      cwd: dir,
      input,
      env: { ...process.env, HOME: dir, ...identity, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    }).toString();
  const writeTree = (entries: { path: string; mode: string; content: string }[], from?: string) => {
    const env = { GIT_INDEX_FILE: path.join(dir, `index-${randomUUID()}`) };
    if (from) git(["read-tree", from], undefined, env);
    for (const { path: file, mode, content } of entries) {
      const sha = git(["hash-object", "-w", "--stdin"], content).trim();
      git(["update-index", "--add", "--cacheinfo", `${mode},${sha},${file}`], undefined, env);
    }
    return git(["write-tree"], undefined, env).trim();
  };
  /** Replaces what is on the main branch. */
  const push = (contents: Record<string, string>) => {
    const entries = Object.entries(contents).map(([name, content]) => ({
      path: name,
      mode: name.endsWith(".sh") ? "100755" : "100644",
      content,
    }));
    const commit = git(["commit-tree", "-m", "Main", writeTree(entries)]).trim();
    git(["update-ref", "refs/heads/main", commit]);
  };
  git(["init", "--bare", "--quiet", "."]);
  push(files);

  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const app = { id: 7, slug: "sentinel-test", pem };
  const code = randomUUID();
  const tokens = new Set<string>();
  const state = {
    installed,
    pulls: [] as FakePull[],
    /** Bodies of the requests for a token. */
    grants: [] as unknown[],
    /** Makes the next request that contains this path fail. */
    failOn: undefined as string | undefined,
  };

  const base = () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port");
    return `http://127.0.0.1:${address.port}`;
  };
  let setupUrl = "";

  const checkJwt = (token: string) => {
    const [head, claims, signature] = token.split(".");
    const valid = createVerify("RSA-SHA256")
      .update(`${head}.${claims}`)
      .verify(publicKey, signature ?? "", "base64url");
    const { iss, iat, exp } = valid ? JSON.parse(Buffer.from(claims, "base64url").toString()) : {};
    if (iss !== "7" || exp * 1000 < Date.now() || exp - iat > 600) {
      throw new Failure(401, "A JSON web token could not be decoded");
    }
  };

  const answer = (method: string, url: URL, token: string, body: any): [number, unknown] => {
    const route = `${method} ${decodeURIComponent(url.pathname)}`;
    if (state.failOn && route.includes(state.failOn)) {
      state.failOn = undefined;
      throw new Failure(502, "Server Error");
    }
    if (route === `POST /app-manifests/${code}/conversions`) {
      return [201, { ...app, client_secret: "unused-secret", webhook_secret: "unused-secret" }];
    }
    if (route.startsWith("GET /users/")) return [200, { type: "User" }];
    if (route === `GET /repos/${repo}/installation`) {
      checkJwt(token);
      if (!state.installed) throw new Failure(404, "Not Found");
      return [200, { id: 5 }];
    }
    if (route === "POST /app/installations/5/access_tokens") {
      checkJwt(token);
      state.grants.push(body);
      const created = `ghs_${randomUUID()}`;
      tokens.add(created);
      return [201, { token: created }];
    }
    if (!tokens.has(token)) throw new Failure(401, "Bad credentials");
    const [verb, rest] = [method, decodeURIComponent(url.pathname).slice(`/repos/${repo}`.length)];
    const sha = rest.split("/").at(-1)!;
    if (verb === "GET") {
      if (rest === "") return [200, { default_branch: "main" }];
      if (rest === "/pulls") {
        const head = url.searchParams.get("head")!.split(":")[1];
        return [200, state.pulls.filter((pull) => pull.head === head)];
      }
      if (rest.startsWith("/git/ref/")) {
        const object = git(["rev-parse", "--verify", `refs/${rest.slice("/git/ref/".length)}`]);
        return [200, { object: { sha: object.trim() } }];
      }
      if (rest.startsWith("/git/commits/")) {
        return [200, { tree: { sha: git(["rev-parse", `${sha}^{tree}`]).trim() } }];
      }
      if (rest.startsWith("/git/blobs/")) {
        const content = Buffer.from(git(["cat-file", "blob", sha])).toString("base64");
        return [200, { content: content.replace(/(.{60})/g, "$1\n"), encoding: "base64" }];
      }
      if (rest.startsWith("/git/trees/")) {
        const lines = git(["ls-tree", "-z", sha]).split("\0").filter(Boolean);
        const tree = lines.map((line) => {
          const [info, name] = line.split("\t");
          const [mode, type, object] = info.split(" ");
          return { path: name, mode, type, sha: object };
        });
        return [200, { tree }];
      }
    }
    if (route === `POST /repos/${repo}/git/trees`) {
      return [201, { sha: writeTree(body.tree, body.base_tree) }];
    }
    if (route === `POST /repos/${repo}/git/commits`) {
      const { name, email } = body.author ?? {};
      const env = name && {
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
      };
      const parents = body.parents.flatMap((parent: string) => ["-p", parent]);
      return [201, { sha: git(["commit-tree", ...parents, body.tree], body.message, env).trim() }];
    }
    if (route === `POST /repos/${repo}/git/refs`) {
      try {
        // An empty old value means that the branch may not exist yet.
        git(["update-ref", body.ref, body.sha, "0".repeat(40)]);
      } catch {
        throw new Failure(422, "Reference already exists");
      }
      return [201, {}];
    }
    if (route === `POST /repos/${repo}/pulls`) {
      git(["rev-parse", "--verify", `refs/heads/${body.head}`]);
      const number = state.pulls.length + 1;
      const pull = { ...body, number, html_url: `${base()}/${repo}/pull/${number}` };
      state.pulls.push(pull);
      return [201, pull];
    }
    throw new Failure(404, "Not Found");
  };

  const read = async (request: IncomingMessage) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    return text;
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://fake");
    const text = await read(request);
    if (url.pathname.endsWith("/settings/apps/new")) {
      // Stands in for GitHub's own page, where the user confirms.
      const manifest = JSON.parse(new URLSearchParams(text).get("manifest")!);
      const back = `${manifest.redirect_url}?code=${code}&state=${url.searchParams.get("state")}`;
      setupUrl = manifest.setup_url;
      response.setHeader("Content-Type", "text/html");
      return response.end(`<h1>Create GitHub App</h1><p>${manifest.name}</p>
        <a href="${back}">Create</a>`);
    }
    if (url.pathname === `/apps/${app.slug}/installations/new`) {
      state.installed = true;
      response.setHeader("Content-Type", "text/html");
      return response.end(`<h1>Install</h1><a href="${setupUrl}">Install</a>`);
    }
    const shown = state.pulls.find((pull) => pull.html_url === base() + url.pathname);
    if (shown) {
      const diff = git(["diff", shown.base, shown.head]);
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      return response.end(`${shown.title}\n\n${shown.body}\n\n${diff}`);
    }
    response.setHeader("Content-Type", "application/json");
    try {
      const token = request.headers.authorization?.replace("Bearer ", "") ?? "";
      const [status, result] = answer(
        request.method!,
        url,
        token,
        text ? JSON.parse(text) : undefined,
      );
      response.writeHead(status).end(JSON.stringify(result));
    } catch (error) {
      const status = error instanceof Failure ? error.status : 404;
      const message = error instanceof Failure ? error.message : "Not Found";
      response.writeHead(status).end(JSON.stringify({ message }));
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

  return {
    url: base(),
    app,
    code,
    state,
    push,
    /** Runs git in the repository behind the fake. */
    git: (...args: string[]) => git(args),
    close: () => {
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyEdits, createPatch, blobSha } from "@sentinel/fixer/edits";
import { Source } from "@sentinel/diagnosis/source";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { checkConnection, finishRegistration, readApp, registration } from "../src/app.ts";
import { openPullRequest } from "../src/pull-request.ts";
import { parseRemote, readLocalRepo } from "../src/repo.ts";
import { startFakeGitHub } from "../src/testing.ts";
import { codeBlock, commitMessage, description, plain, title, type Proposal } from "../src/text.ts";

const REPO = { owner: "acme", name: "shop" };
const FILES = {
  "README.md": "hi\n",
  "web/lib/a.ts": "one\ntwo\nthree\n",
  "web/run.sh": "echo 1\n",
  "web/[id]/ä.ts": "x\r\ny",
};

function proposal(edits: [file: string, find: string, replace: string][]): Proposal {
  const app = Object.entries(FILES)
    .filter(([name]) => name.startsWith("web/"))
    .map(([name, text]): [string, string] => [name.slice(4), text]);
  const changes = applyEdits(
    new Source(new Map(app)),
    edits.map(([file, find, replace]) => ({ file, find, replace })),
  );
  const shared = { costUsd: 0, turns: 1 };
  return {
    finding: {
      id: "0a1b2c3d-0000-4000-8000-000000000000",
      label: "F-2",
      message: "GET /x returned 500",
      instructions: ["Open /x"],
      reproduced: 3,
      attempts: 3,
    },
    diagnosis: {
      ...shared,
      status: "explained",
      summary: "Two is wrong",
      explanation: "",
      causes: [],
      test: { name: "x", source: "test()", checkLines: [1], failure: "no", runs: 3 },
    },
    fix: {
      ...shared,
      attempts: 1,
      status: "verified",
      summary: "Use 2",
      explanation: "",
      patch: createPatch(changes, "web"),
      files: changes.map(({ file }) => `web/${file}`),
      originals: Object.fromEntries(
        changes.map(({ file, before }) => [`web/${file}`, blobSha(before)]),
      ),
      proof: { runs: 3, tests: { passed: 4, total: 4 }, crawl: { pages: 2, actions: 5 } },
    },
  };
}
const SIMPLE = proposal([["lib/a.ts", "two", "2"]]);
const LOCAL = { prefix: "", author: { name: "Ada", email: "ada@example.com" } };

async function github(options?: { installed?: boolean }) {
  const fake = await startFakeGitHub("acme/shop", FILES, options);
  onTestFinished(fake.close);
  vi.stubEnv("SENTINEL_GITHUB_API", fake.url);
  vi.stubEnv("SENTINEL_GITHUB_URL", fake.url);
  return fake;
}
afterEach(() => vi.unstubAllEnvs());

describe("openPullRequest", () => {
  it("puts exactly the fix on a new branch", async () => {
    const fake = await github();
    const change = proposal([
      ["lib/a.ts", "two", "2"],
      ["run.sh", "1", "2"],
      ["[id]/ä.ts", "y", "z"],
    ]);
    const main = fake.git("rev-parse", "main");
    const result = await openPullRequest(fake.app, LOCAL, REPO, change);
    expect(result).toEqual({ number: 1, url: `${fake.url}/acme/shop/pull/1` });

    const [pull] = fake.state.pulls;
    expect(pull).toMatchObject({
      head: "sentinel/f-2-0a1b2c3d",
      base: "main",
      title: "Fix: Use 2",
    });
    expect(fake.git("rev-parse", "main")).toBe(main);
    expect(fake.git("rev-parse", `${pull.head}^`)).toBe(main);
    expect(fake.git("log", "-1", "--format=%an <%ae>, %cn", pull.head).trim()).toBe(
      "Ada <ada@example.com>, Ada",
    );
    const changed = fake.git("diff", "--name-status", "-z", "main", pull.head);
    expect(changed.split("\0").filter(Boolean)).toEqual(
      ["web/[id]/ä.ts", "web/lib/a.ts", "web/run.sh"].flatMap((name) => ["M", name]),
    );
    expect(fake.git("show", `${pull.head}:web/lib/a.ts`)).toBe("one\n2\nthree\n");
    expect(fake.git("show", `${pull.head}:web/[id]/ä.ts`)).toBe("x\r\nz");
    expect(fake.git("ls-tree", pull.head, "web/run.sh")).toContain("100755");
  });

  it("asks for as little access as it needs", async () => {
    const fake = await github();
    await openPullRequest(fake.app, LOCAL, REPO, SIMPLE);
    expect(fake.state.grants).toEqual([
      { repositories: ["shop"], permissions: { contents: "write", pull_requests: "write" } },
    ]);
  });

  it("returns the same pull request when repeated", async () => {
    const fake = await github();
    const first = await openPullRequest(fake.app, LOCAL, REPO, SIMPLE);
    expect(await openPullRequest(fake.app, LOCAL, REPO, SIMPLE)).toEqual(first);
    expect(fake.state.pulls).toHaveLength(1);
  });

  it("finishes after it was cut off, but leaves other people's branches alone", async () => {
    const fake = await github();
    fake.state.failOn = "POST /repos/acme/shop/pulls";
    await expect(openPullRequest(fake.app, LOCAL, REPO, SIMPLE)).rejects.toThrow("502");
    expect(await openPullRequest(fake.app, LOCAL, REPO, SIMPLE)).toMatchObject({ number: 1 });

    const other = { ...SIMPLE, finding: { ...SIMPLE.finding, id: "ffffffff-0" } };
    fake.git("update-ref", "refs/heads/sentinel/f-2-ffffffff", "main");
    await expect(openPullRequest(fake.app, LOCAL, REPO, other)).rejects.toThrow("different branch");
    expect(fake.git("rev-parse", "sentinel/f-2-ffffffff")).toBe(fake.git("rev-parse", "main"));
  });

  it("refuses when GitHub has other code than what was tested", async () => {
    const fake = await github();
    const attempt = () => expect(openPullRequest(fake.app, LOCAL, REPO, SIMPLE)).rejects;
    // Even if the patch itself would still fit.
    fake.push({ ...FILES, "web/lib/a.ts": `${FILES["web/lib/a.ts"]}four\n` });
    await attempt().toThrow("web/lib/a.ts isn't the same");
    fake.push({ "README.md": "hi\n" });
    await attempt().toThrow("isn't the same");
    expect(fake.state.pulls).toHaveLength(0);
    expect(fake.git("branch", "--list").trim()).not.toContain("sentinel/");
  });

  it("explains a missing installation, a revoked key and an old fix", async () => {
    const fake = await github({ installed: false });
    const attempt = (app = fake.app, change = SIMPLE) =>
      expect(openPullRequest(app, LOCAL, REPO, change)).rejects;
    await attempt().toThrow("isn't installed on acme/shop");
    const other = await github();
    vi.stubEnv("SENTINEL_GITHUB_API", fake.url);
    await attempt(other.app).toThrow("connect again");
    fake.state.installed = true;
    const old = { ...SIMPLE, fix: { ...SIMPLE.fix, originals: undefined } };
    await attempt(fake.app, old).toThrow("older version");
  });
});

describe("connecting", () => {
  it("registers a private app and keeps only its key, readable by the owner", async () => {
    const fake = await github({ installed: false });
    const dir = await mkdtemp(path.join(tmpdir(), "config-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    vi.stubEnv("SENTINEL_CONFIG_DIR", path.join(dir, "sentinel"));

    expect(await checkConnection(await readApp(), REPO)).toEqual({ state: "disconnected" });
    const { url, manifest } = await registration(REPO, "http://localhost:4000", "s1");
    expect(url).toBe(`${fake.url}/settings/apps/new?state=s1`);
    expect(JSON.parse(manifest)).toMatchObject({
      public: false,
      redirect_url: "http://localhost:4000/github/callback",
      default_permissions: { contents: "write", pull_requests: "write" },
    });

    await expect(finishRegistration("../wrong")).rejects.toThrow("GitHub answered");
    await finishRegistration(fake.code);
    const app = await readApp();
    expect(app).toEqual(fake.app);
    const file = path.join(dir, "sentinel/github-app.json");
    expect(await readFile(file, "utf8")).not.toContain("unused-secret");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

    expect(await checkConnection(app, REPO)).toEqual({
      state: "not-installed",
      installUrl: `${fake.url}/apps/sentinel-test/installations/new`,
    });
    fake.state.installed = true;
    expect(await checkConnection(app, REPO)).toEqual({ state: "ready", installation: 5 });
  });
});

describe("local repository", () => {
  it("understands GitHub addresses and nothing else", () => {
    const good = [
      "https://github.com/acme/shop.git",
      "https://github.com/acme/shop",
      "https://user:secret@github.com/acme/shop.git",
      "git@github.com:acme/shop.git",
      "ssh://git@github.com/acme/shop.git",
    ];
    for (const remote of good) expect(parseRemote(remote)).toEqual(REPO);
    const bad = ["", "https://gitlab.com/acme/shop", "https://github.com.evil.com/a/b", "../shop"];
    for (const remote of bad) expect(parseRemote(remote)).toBeUndefined();
  });

  it("reads the remote, the author and the folder within the repository", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "local-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
    git("init", "--quiet");
    git("remote", "add", "origin", "git@github.com:acme/shop.git");
    git("config", "user.name", "Ada");
    git("config", "user.email", "ada@example.com");
    await mkdir(path.join(dir, "code"));
    expect(await readLocalRepo(path.join(dir, "code"))).toEqual({
      ...LOCAL,
      repo: REPO,
      prefix: "code/",
    });
  });
});

describe("text", () => {
  const EVIL =
    "@octocat fixes #1, closes GH-2 and https://github.com/a/b/issues/3\n\n# Hi <img src=x> [a](b) `c` \u202eabc";

  it("can't notify people, close issues or add markup", () => {
    const change = structuredClone(SIMPLE);
    change.fix.summary = change.fix.explanation = EVIL;
    change.diagnosis.summary = change.diagnosis.explanation = EVIL;
    change.finding.message = EVIL;
    change.finding.instructions = [EVIL];
    for (const text of [title(change), commitMessage(change), description(change)]) {
      expect(text).not.toMatch(/@octocat|#1|GH-2|:\/\/|\u202e/);
    }
    expect(description(change)).not.toMatch(/(?<!\\)<img|(?<!\\)\[a|(?<!\\)`c/);
    expect(title(change)).not.toContain("\n");
  });

  it("keeps ordinary text readable", () => {
    expect(plain("Use >= instead of > for $50.00")).toBe("Use \\>= instead of \\> for $50.00");
  });

  it("keeps code inside its block", () => {
    expect(codeBlock("a\n```\nb")).toBe("````\na\n```\nb\n````");
  });
});

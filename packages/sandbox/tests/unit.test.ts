import { mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createFrameReader, encodeFrame } from "../src/frames.ts";
import { createSnapshot, inspectApp, replaceFiles } from "../src/snapshot.ts";
import { parseVitestReport } from "../src/vitest-report.ts";
import { createRepo, manifest } from "./fixture.ts";

async function snapshotFiles(repo: string, appPath: string) {
  const target = await mkdtemp(path.join(tmpdir(), "sandbox-snapshot-"));
  onTestFinished(() => rm(target, { recursive: true, force: true }));
  await createSnapshot(repo, appPath, target);
  const entries = await readdir(target, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(target, path.join(entry.parentPath, entry.name)))
    .sort();
}

describe("snapshot", () => {
  it("replaces files, but only real ones inside the app", async () => {
    const repo = await createRepo({ "secret.txt": "x", "web/a.ts": "old", "web/lib/b.ts": "old" });
    const app = path.join(repo, "web");
    await symlink("../secret.txt", path.join(app, "link.txt"));
    await symlink("..", path.join(app, "up"));
    await replaceFiles(app, { "a.ts": "new", "lib/b.ts": "new" });
    expect(await readFile(path.join(app, "a.ts"), "utf8")).toBe("new");
    expect(await readFile(path.join(app, "lib/b.ts"), "utf8")).toBe("new");
    for (const name of ["../secret.txt", "link.txt", "up/secret.txt", "missing.ts", "."]) {
      await expect(replaceFiles(app, { [name]: "new" })).rejects.toThrow("isn't a file");
    }
    expect(await readFile(path.join(repo, "secret.txt"), "utf8")).toBe("x");
  });

  it("copies the app and root config, but no siblings, secrets or build output", async () => {
    const repo = await createRepo({
      "package.json": "{}",
      ".env": "KEY=secret",
      ".npmrc": "token",
      "apps/web/package.json": manifest({}),
      "apps/web/.env.local": "KEY=secret",
      "apps/web/.env.example": "KEY=",
      "apps/web/node_modules/x/index.js": "",
      "apps/web/src/index.ts": "",
      "benchmarks/web/bugs.json": "[]",
    });
    expect(await snapshotFiles(repo, "apps/web")).toEqual([
      "apps/web/.env.example",
      "apps/web/package.json",
      "apps/web/src/index.ts",
      "package.json",
      "pnpm-lock.yaml",
    ]);
  });

  it("copies nested folders of a single-package repo", async () => {
    const repo = await createRepo({ "package.json": manifest({}), "src/a.ts": "", ".git/x": "" });
    expect(await snapshotFiles(repo, ".")).toEqual(["package.json", "pnpm-lock.yaml", "src/a.ts"]);
  });
});

describe("inspectApp", () => {
  it("rejects apps outside the repo", async () => {
    const repo = await createRepo({ "package.json": manifest({}) });
    await expect(inspectApp(repo, "..")).rejects.toThrow("outside the repository");
  });

  it("rejects workspace dependencies", async () => {
    const repo = await createRepo({
      "package.json": manifest({}, { dependencies: { ui: "workspace:*" } }),
    });
    await expect(inspectApp(repo, ".")).rejects.toThrow("ui");
  });
});

describe("parseVitestReport", () => {
  it("counts tests and describes failures", () => {
    const json = JSON.stringify({
      testResults: [
        {
          name: "/app/tests/a.test.ts",
          status: "failed",
          assertionResults: [
            { status: "passed", fullName: "a works" },
            { status: "failed", fullName: "a breaks", failureMessages: ["expected 1 to be 2"] },
          ],
        },
        { name: "/app/tests/b.test.ts", status: "failed", message: "boom", assertionResults: [] },
      ],
    });
    expect(parseVitestReport(json, "/app")).toEqual({
      total: 3,
      passed: 1,
      failed: 2,
      failures: [
        { name: "a breaks", file: "tests/a.test.ts", message: "expected 1 to be 2" },
        { name: "(file failed to load)", file: "tests/b.test.ts", message: "boom" },
      ],
    });
  });

  it("ignores malformed reports", () => {
    for (const json of ["", "{", "null", "[]", '{"testResults":5}']) {
      expect(parseVitestReport(json, "/app")).toBeUndefined();
    }
  });
});

describe("tunnel frames", () => {
  it("survive being split at every byte", () => {
    const frames = [encodeFrame(1, 0), encodeFrame(2, 1, Buffer.from("hello")), encodeFrame(1, 2)];
    const seen: string[] = [];
    const read = createFrameReader((id, type, data) => seen.push(`${id}:${type}:${data}`));
    for (const byte of Buffer.concat(frames)) read(Buffer.from([byte]));
    expect(seen).toEqual(["1:0:", "2:1:hello", "1:2:"]);
  });

  it("reject absurd lengths", () => {
    const header = encodeFrame(1, 1);
    header.writeUInt32BE(0xffffffff, 5);
    expect(() => createFrameReader(() => {})(header)).toThrow("too large");
  });
});

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Source } from "@sentinel/diagnosis/source";
import type { StepResult } from "@sentinel/sandbox";
import { describe, expect, it, onTestFinished } from "vitest";
import { applyEdits, blobSha, createPatch, isProtected } from "../src/edits.ts";
import { compareTests } from "../src/verify.ts";

const source = (files: Record<string, string>) => new Source(new Map(Object.entries(files)));

describe("isProtected", () => {
  it("covers tests, settings and dependencies", () => {
    const files = [
      "tests/cart.ts",
      "lib/__tests__/a.ts",
      "lib/cart.test.ts",
      "lib/cart.spec.tsx",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "vitest.config.mts",
      "next.config.ts",
      "tsconfig.json",
      ".github/workflows/ci.yml",
      ".eslintrc",
    ];
    expect(files.filter((file) => !isProtected(file))).toEqual([]);
  });

  it("leaves ordinary code alone", () => {
    const files = ["lib/cart.ts", "app/products/[slug]/page.tsx", "lib/latest.ts", "app/spec.tsx"];
    expect(files.filter(isProtected)).toEqual([]);
  });
});

describe("applyEdits", () => {
  const files = source({ "a.ts": "one\ntwo\none\n", "a.test.ts": "x", "w.ts": "one\r\ntwo\r\n" });

  it("applies several edits to one file", () => {
    const edits = [
      { file: "a.ts", find: "two", replace: "2 $& $1" },
      { file: "./a.ts", find: "$1\none", replace: "$1\n1" },
    ];
    expect(applyEdits(files, edits)).toEqual([
      { file: "a.ts", before: "one\ntwo\none\n", after: "one\n2 $& $1\n1\n" },
    ]);
  });

  it("keeps Windows line endings", () => {
    const [change] = applyEdits(files, [{ file: "w.ts", find: "one\ntwo", replace: "1\n2" }]);
    expect(change.after).toBe("1\r\n2\r\n");
  });

  it("refuses edits that are unclear, empty or off limits", () => {
    const attempt = (file: string, find: string, replace = "x") =>
      expect(() => applyEdits(files, [{ file, find, replace }]));
    attempt("a.ts", "one").toThrow("2 times");
    attempt("a.ts", "three").toThrow("isn't in a.ts");
    attempt("a.ts", " ").toThrow("which code");
    attempt("a.ts", "two", "two").toThrow("don't change anything");
    attempt("a.test.ts", "x", "y").toThrow("off limits");
    attempt("lib/../a.test.ts", "x", "y").toThrow("off limits");
    attempt("../a.ts", "one").toThrow("no file");
    attempt("new.ts", "one").toThrow("no file");
    attempt("a.ts", "two", "\u202etwo").toThrow("invisible");
    expect(() => applyEdits(files, [])).toThrow("at least one");
  });
});

describe("blobSha", () => {
  it("matches git", () => {
    const text = "größe\r\n";
    const sha = execFileSync("git", ["hash-object", "--stdin"], { input: text });
    expect(blobSha(text)).toBe(sha.toString().trim());
  });
});

describe("createPatch", () => {
  it("makes a patch that git applies at the root of the repository", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "patch-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const before = {
      "[id]/page.tsx": "a\nb\nc\n",
      "end.ts": "-- x\nlast",
      "my file.ts": "x\r\ny\r\n",
    };
    for (const [name, text] of Object.entries(before)) {
      await mkdir(path.dirname(path.join(dir, "apps/web", name)), { recursive: true });
      await writeFile(path.join(dir, "apps/web", name), text);
    }
    const edits = [
      { file: "[id]/page.tsx", find: "b", replace: "B\nB2" },
      { file: "end.ts", find: "-- x\nlast", replace: "++ y\nend" },
      { file: "my file.ts", find: "y", replace: "z" },
    ];
    const changes = applyEdits(source(before), edits);
    execFileSync("git", ["apply"], { cwd: dir, input: createPatch(changes, "apps/web") });
    for (const { file, after } of changes) {
      expect(await readFile(path.join(dir, "apps/web", file), "utf8")).toBe(after);
    }
  });

  it("refuses very large changes", () => {
    const change = { file: "a.ts", before: "a\n", after: "b\n".repeat(200) };
    expect(() => createPatch([change], ".")).toThrow("smaller fix");
  });
});

describe("compareTests", () => {
  const step = (failures: string[], total = 5): StepResult => ({
    name: "test",
    status: failures.length > 0 ? "failed" : "passed",
    exitCode: 0,
    durationMs: 1,
    output: "output",
    tests: {
      total,
      passed: total - failures.length,
      failed: failures.length,
      failures: failures.map((name) => ({ name, file: "a.test.ts", message: "no" })),
    },
  });
  const plain = (status: StepResult["status"]): StepResult => ({
    ...step([]),
    status,
    tests: undefined,
  });

  it("accepts tests that failed before", () => {
    expect(compareTests(step(["old"]), step(["old"]))).toEqual({ passed: 4, total: 5 });
    expect(compareTests(step(["old"]), step([]))).toEqual({ passed: 5, total: 5 });
  });

  it("rejects broken, missing and crashed tests", () => {
    expect(() => compareTests(step(["old"]), step(["new"]))).toThrow("a.test.ts: new");
    expect(() => compareTests(step([]), step([], 4))).toThrow("no longer run");
    expect(() => compareTests(step([]), plain("failed"))).toThrow("don't finish");
    expect(() => compareTests(plain("passed"), plain("failed"))).toThrow("output");
  });

  it("claims nothing for apps without a test report", () => {
    expect(compareTests(plain("skipped"), plain("skipped"))).toBeUndefined();
    expect(compareTests(plain("passed"), plain("passed"))).toBeUndefined();
    expect(compareTests(plain("failed"), plain("failed"))).toBeUndefined();
  });
});

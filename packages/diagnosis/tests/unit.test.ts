import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Finding } from "@sentinel/crawler";
import { describe, expect, it, onTestFinished } from "vitest";
import { Source } from "../src/source.ts";
import { renderSpec, type Checks } from "../src/spec.ts";

describe("Source", () => {
  it("leaves out secrets, dependencies, links and binary files", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "source-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const app = path.join(dir, "app");
    await mkdir(path.join(app, "node_modules/x"), { recursive: true });
    await mkdir(path.join(app, "lib"));
    await writeFile(path.join(dir, "answers.txt"), "outside");
    await writeFile(path.join(app, ".env.local"), "KEY=1");
    await writeFile(path.join(app, "node_modules/x/index.js"), "x");
    await writeFile(path.join(app, "logo.bin"), "a\0b");
    await writeFile(path.join(app, "lib/a.ts"), "export const a = 1;");
    await symlink(path.join(dir, "answers.txt"), path.join(app, "answers.txt"));

    const source = await Source.load(app);
    expect(source.list()).toBe("lib/a.ts");
    expect(source.read("lib/a.ts", 1)).toBe("1: export const a = 1;");
    for (const file of [
      "../answers.txt",
      "answers.txt",
      ".env.local",
      path.join(dir, "answers.txt"),
    ]) {
      expect(() => source.read(file, 1)).toThrow("no file");
    }
  });

  const source = new Source(
    new Map([["a.ts", "function f() {\n  return 1;\n}\nfunction g() {\n  return 1;\n}\n"]]),
  );

  it("works out line numbers from quoted code", () => {
    expect(source.locate("a.ts", "function g() {\nreturn 1;")).toEqual({
      file: "a.ts",
      startLine: 4,
      endLine: 5,
      code: "function g() {\n  return 1;",
    });
  });

  it("rejects code that is missing, unclear or empty", () => {
    expect(() => source.locate("a.ts", "return 2;")).toThrow("isn't in a.ts");
    expect(() => source.locate("a.ts", "return 1;")).toThrow("2 times");
    expect(() => source.locate("a.ts", "\n ")).toThrow("Quote the code");
  });

  it("searches without regard to case", () => {
    expect(source.search("FUNCTION G")).toBe("a.ts:4: function g() {");
    expect(source.search("zzz")).toBe("No matches.");
  });
});

const NONE: Checks = { shows: [], hides: [], controls: [], requests: [] };
const finding = (values: Partial<Finding>): Finding => ({
  id: "F-1",
  kind: "wrong-behavior",
  target: "x",
  message: "x",
  page: "/",
  steps: [],
  instructions: [],
  reproduced: 3,
  attempts: 3,
  status: "confirmed",
  ...values,
});

describe("renderSpec", () => {
  it("keeps hostile text inside strings and comments", () => {
    const evil = '"); process.exit(); //`${1}`\n\u2028*/ evil()';
    const { source, checkLines } = renderSpec(
      evil,
      finding({ message: evil }),
      [
        { type: "visit", path: evil },
        { type: "fill", selector: evil, label: evil, value: evil },
      ],
      {
        shows: [evil],
        hides: [evil],
        controls: [{ role: "button", name: evil, state: "enabled" }],
        requests: [{ method: "POST", path: evil, times: 1 }],
      },
    );
    // Without strings and comments, nothing from the text may be left.
    const code = source.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/.*/g, "");
    expect(code).not.toMatch(/evil|exit/);
    const lines = source.split("\n");
    expect(checkLines.map((line) => lines[line - 1].trim()).at(0)).toMatch(/^await expect/);
    expect(lines[checkLines.at(-1)!]).toBe("});");
  });

  it("joins texts that have to appear in order, whatever they contain", () => {
    const { source } = renderSpec("x", finding({}), [], { ...NONE, shows: ["a/b (1)", "$5.00"] });
    expect(source).toContain(String.raw`/a\/b\s+\(1\)[\s\S]*\$5\.00/`);
  });

  it("checks that the original error is gone", () => {
    const render = (values: Partial<Finding>) => renderSpec("x", finding(values), [], NONE).source;
    const crash = render({ kind: "http-5xx", target: "POST /orders/:id" });
    expect(crash).toContain(String.raw`/^\/orders\/[^/]+$/`);
    expect(crash).toContain(">= 500");
    expect(render({ kind: "console-error", target: "GET /a.png" })).toContain(">= 400");
    expect(render({ kind: "uncaught-exception", target: "Boom" })).toContain('"pageerror"');
    expect(render({ kind: "wrong-behavior" })).not.toContain("errors");
  });
});

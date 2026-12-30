import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { startFakeClaude, type Turn } from "@sentinel/agent/testing";
import type { Finding } from "@sentinel/crawler";
import type { Diagnosis } from "@sentinel/diagnosis";
import { describe, it, type TestContext } from "vitest";
import { blobSha } from "../src/edits.ts";
import { fixAll } from "../src/fix.ts";

// These follow scripts instead of a real model. They test everything around the model.

const FILES = {
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n",
  "web/package.json": JSON.stringify({
    name: "web",
    scripts: { build: "node --check step.js", test: "node own.test.js", start: "node server.js" },
  }),
  "web/step.js":
    "exports.STEP = 2;\nexports.NAME = 'Counter';\nexports.about = () => 'About us';\n",
  "web/own.test.js":
    "if (require('./step.js').NAME !== 'Counter') throw new Error('Wrong name');\n",
  "web/server.js": `
    const { STEP, NAME, about } = require("./step.js");
    require("node:http").createServer((request, response) => {
      response.setHeader("Content-Type", "text/html");
      const page = (body) => response.end('<!doctype html><link rel="icon" href="data:,">' + body);
      if (request.url !== "/about") return page(\`<h1>\${NAME}</h1><a href="/about">About</a>
        <p>Count: <span id="n">0</span></p>
        <button onclick="n.textContent = Number(n.textContent) + \${STEP}">Add</button>\`);
      try { page(about()); } catch { response.statusCode = 500; page("Error"); }
    }).listen(process.env.PORT);
  `,
};

const FINDING: Finding = {
  id: "F-1",
  kind: "wrong-behavior",
  target: "Adds two",
  message: "Adds two",
  page: "/",
  steps: [],
  instructions: ["Open /", 'Click "Add"'],
  reproduced: 3,
  attempts: 3,
  status: "confirmed",
};

const diagnosed = (expected: string): Diagnosis => ({
  status: "explained",
  summary: "The step is 2",
  explanation: "",
  causes: [{ file: "step.js", startLine: 1, endLine: 1, code: "exports.STEP = 2;" }],
  test: {
    name: "adds 1",
    source: `import { expect, test } from "@playwright/test";
test("adds 1", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button").click();
  await expect(page.locator("body")).toContainText("${expected}", { timeout: 1000 });
});`,
    checkLines: [5],
    failure: "Count: 2",
    runs: 3,
  },
  costUsd: 0,
  turns: 1,
});

const propose =
  (...edits: [file: string, find: string, replace: string][]): Turn =>
  () => [
    [
      "propose_fix",
      {
        summary: "Add 1 per click",
        explanation: "",
        edits: edits.map(([file, find, replace]) => ({ file, find, replace })),
      },
    ],
  ];
const RIGHT: [string, string, string] = ["step.js", "STEP = 2", "STEP = 1"];

// Tests that run at the same time each need their own `expect` and cleanup.
async function run(
  { expect, onTestFinished }: TestContext,
  script: Turn[],
  findings: Finding[],
  diagnoses: Map<string, Diagnosis>,
) {
  const repoDir = await mkdtemp(path.join(tmpdir(), "fixer-"));
  onTestFinished(() => rm(repoDir, { recursive: true, force: true }));
  await mkdir(path.join(repoDir, "web"));
  for (const [name, text] of Object.entries(FILES)) await writeFile(path.join(repoDir, name), text);
  const claude = await startFakeClaude(() => script);
  onTestFinished(claude.close);
  const client = new Anthropic({
    baseURL: claude.url,
    apiKey: "test",
    authToken: null,
    maxRetries: 0,
  });
  const caFile = process.env.SENTINEL_CA_FILE;
  const shared = { repoDir, appPath: "web", caFile, budgetUsd: 5, client };
  const results = await fixAll({ ...shared, findings, diagnoses });
  // Fixes are only tried on copies.
  for (const [name, text] of Object.entries(FILES)) {
    expect(await readFile(path.join(repoDir, name), "utf8")).toBe(text);
  }
  const answers = claude.requests.slice(1).map(({ messages }) => {
    const content = messages.at(-1)!.content;
    return typeof content === "string" ? content : String(content[0].content);
  });
  return { results, answers, requests: claude.requests };
}

describe.concurrent("fixAll", () => {
  it("turns down fixes that break something, until one passes every check", async (context) => {
    const { expect } = context;
    const { results, answers } = await run(
      context,
      [
        propose(["own.test.js", "'Counter'", "'x'"]),
        propose(["step.js", "STEP = 2;", "STEP = ;"]),
        propose(RIGHT, ["step.js", "'Counter'", "'Clicker'"]),
        propose(RIGHT, ["step.js", "'About us'", "missing"]),
        propose(RIGHT),
      ],
      [FINDING],
      new Map([["F-1", diagnosed("Count: 1")]]),
    );
    expect(answers[0]).toContain("off limits");
    expect(answers[1]).toContain("The build step failed");
    expect(answers[2]).toContain("breaks the app's own tests");
    expect(answers[3]).toMatch(/new problem:\nGET \/about returned 500/);
    expect(results.get("F-1")).toMatchObject({
      status: "verified",
      attempts: 4,
      files: ["web/step.js"],
      originals: { "web/step.js": blobSha(FILES["web/step.js"]) },
      patch: expect.stringContaining("-exports.STEP = 2;\n+exports.STEP = 1;"),
      proof: { runs: 3, crawl: { pages: 2 } },
    });
  });

  it("hands out only the reason when no fix passes", async (context) => {
    const { expect } = context;
    const wrong = propose(["step.js", "STEP = 2", "STEP = 3"]);
    const { results, answers } = await run(
      context,
      [wrong, wrong, wrong, wrong, propose(RIGHT)],
      [FINDING],
      new Map([["F-1", diagnosed("Count: 1")]]),
    );
    expect(answers[0]).toContain("The test still fails in 3 of 3 runs");
    const result = results.get("F-1");
    expect(result).toMatchObject({ status: "none", attempts: 4 });
    expect(result).toMatchObject({ reason: expect.stringContaining("None of the 4 fixes") });
    expect(result).not.toHaveProperty("patch");
  });

  it("skips tests that don't fail on a new copy, and problems without a diagnosis", async (context) => {
    const { expect } = context;
    const { results, requests } = await run(
      context,
      [],
      [FINDING, { ...FINDING, id: "F-2" }],
      new Map<string, Diagnosis>([
        ["F-1", diagnosed("Count: 2")],
        ["F-2", { status: "unexplained", reason: "", costUsd: 0, turns: 0 }],
      ]),
    );
    expect(requests).toHaveLength(0);
    expect([...results.keys()]).toEqual(["F-1"]);
    expect(results.get("F-1")).toMatchObject({ reason: expect.stringContaining("new copy") });
  });
});

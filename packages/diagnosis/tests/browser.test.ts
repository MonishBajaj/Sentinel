import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { startFakeClaude, type Turn } from "@sentinel/agent/testing";
import type { Finding } from "@sentinel/crawler";
import { describe, expect, it, onTestFinished } from "vitest";
import { diagnoseAll } from "../src/diagnose.ts";
import { runSpec } from "../src/run-spec.ts";

// These follow scripts instead of a real model. They test everything around the model.

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return `http://127.0.0.1:${address.port}`;
}

/** Each press should add 1, but adds `step`. */
const counter = (step: number) =>
  serve((_, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<!doctype html><link rel="icon" href="data:,"><h1>Counter</h1>
      <p>Count: <span id="n">0</span></p>
      <button onclick="n.textContent = Number(n.textContent) + ${step}">Add</button>`);
  });

const FINDING: Finding = {
  id: "F-1",
  kind: "wrong-behavior",
  target: "Adds two",
  message: "Adds two",
  page: "/",
  steps: [
    { type: "visit", path: "/" },
    { type: "click", selector: "body > button", label: "Add" },
  ],
  instructions: ["Open /", 'Click "Add"'],
  reproduced: 3,
  attempts: 3,
  status: "confirmed",
};

const tryTest =
  (values: Record<string, unknown>): Turn =>
  () => [
    ["try_test", { name: "adds 1", shows: [], hides: [], controls: [], requests: [], ...values }],
  ];
const submit =
  (code = "const STEP = 2;"): Turn =>
  () => [
    [
      "submit_diagnosis",
      { summary: "The step is 2", explanation: "", causes: [{ file: "counter.js", code }] },
    ],
  ];

async function run(script: Turn[], findings = [FINDING], budgetUsd = 5) {
  const appDir = await mkdtemp(path.join(tmpdir(), "app-"));
  onTestFinished(() => rm(appDir, { recursive: true, force: true }));
  await writeFile(path.join(appDir, "counter.js"), "// Counts presses.\nconst STEP = 2;\n");
  const claude = await startFakeClaude(() => script);
  onTestFinished(claude.close);
  const client = new Anthropic({
    baseURL: claude.url,
    apiKey: "test",
    authToken: null,
    maxRetries: 0,
  });
  const url = await counter(2);
  const results = await diagnoseAll({ url, appDir, findings, budgetUsd, client });
  const answers = claude.requests.slice(1).map(({ messages }) => {
    const content = messages.at(-1)!.content;
    return typeof content === "string" ? content : String(content[0].content);
  });
  return { results, answers, requests: claude.requests };
}

describe("diagnoseAll", () => {
  it("writes a test that fails now and passes once the bug is gone", async () => {
    const { results } = await run([tryTest({ shows: ["Count: 1"] }), submit()]);
    const diagnosis = results.get("F-1");
    if (diagnosis?.status !== "explained") throw new Error(JSON.stringify(diagnosis));
    expect(diagnosis.causes).toEqual([
      { file: "counter.js", startLine: 2, endLine: 2, code: "const STEP = 2;" },
    ]);
    expect(diagnosis.test).toMatchObject({ runs: 3, failure: expect.stringContaining("Count: 1") });
    expect(diagnosis.test.source).toContain('getByRole("button", { name: "Add", exact: true })');

    const attempts = await runSpec(diagnosis.test, await counter(1));
    expect(attempts).toEqual(Array(3).fill({ outcome: "passed" }));
  });

  it("turns down tests that prove nothing, and a diagnosis without a test", async () => {
    const { results, answers } = await run([
      submit(),
      tryTest({ shows: ["Counter"] }),
      submit(),
      tryTest({ hides: ["Count: 2"] }),
      tryTest({ shows: ["Count: 1"] }),
      submit("const STEP = 3;"),
      () => "I can't tell.",
    ]);
    expect(answers[0]).toContain("First use try_test");
    expect(answers[1]).toContain("passes on the app as it is");
    expect(answers[2]).toContain("First use try_test");
    expect(answers[3]).toContain("a blank page would pass");
    expect(answers[4]).toContain("failed on a check in all 3 runs");
    expect(answers[5]).toContain("isn't in counter.js");
    expect(results.get("F-1")).toMatchObject({ status: "unexplained", reason: "I can't tell." });
  });

  it("skips flaky findings, and stops asking after the API fails", async () => {
    const failure = { type: "error", error: { type: "invalid_request_error", message: "No luck" } };
    const { results, requests } = await run(
      [() => failure],
      [
        { ...FINDING, status: "flaky" },
        { ...FINDING, id: "F-2" },
        { ...FINDING, id: "F-3" },
      ],
    );
    expect([...results.keys()]).toEqual(["F-2", "F-3"]);
    expect(requests).toHaveLength(1);
    expect(results.get("F-3")).toMatchObject({ reason: expect.stringContaining("No luck") });
  });

  it("carries on when one finding can't be replayed", async () => {
    const gone: Finding = {
      ...FINDING,
      steps: [FINDING.steps[0], { type: "click", selector: "body > nav", label: "Menu" }],
    };
    const { results } = await run(
      [tryTest({ shows: ["Count: 1"] }), submit()],
      [gone, { ...FINDING, id: "F-2" }],
    );
    expect(results.get("F-1")).toMatchObject({ status: "unexplained" });
    expect(results.get("F-2")).toMatchObject({ status: "explained" });
  });

  it("stays within the budget", async () => {
    const { results, requests } = await run([submit()], [FINDING], 0.01);
    expect(requests).toHaveLength(0);
    expect(results.get("F-1")).toMatchObject({ reason: expect.stringContaining("budget") });
  });
});

describe("runSpec", () => {
  it("keeps the page away from other sites and the test away from secrets", async () => {
    let visits = 0;
    const other = await serve((_, response) => {
      visits += 1;
      response.end("secret");
    });
    const app = await serve((_, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<p>App</p><script>
        fetch("${other}", { mode: "no-cors" }).then(() => document.body.append("reached"),
          () => document.body.append("blocked"));</script>`);
    });
    process.env.SENTINEL_TEST_SECRET = "1";
    onTestFinished(() => {
      delete process.env.SENTINEL_TEST_SECRET;
    });
    const source = `import { expect, test } from "@playwright/test";
test("x", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("body")).toContainText("blocked");
  expect(process.env.SENTINEL_TEST_SECRET).toBeUndefined();
});`;
    const attempts = await runSpec({ source, checkLines: [4, 5] }, app);
    expect(attempts).toEqual(Array(3).fill({ outcome: "passed" }));
    expect(visits).toBe(0);
  });

  it("tells a failed step from a failed check", async () => {
    const source = `import { test } from "@playwright/test";
test("x", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Nope").click({ timeout: 500 });
});`;
    const attempts = await runSpec({ source, checkLines: [5] }, await counter(1));
    expect(attempts.map(({ outcome }) => outcome)).toEqual(["broken", "broken", "broken"]);
  });
});

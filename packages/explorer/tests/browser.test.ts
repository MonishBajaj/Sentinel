import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkAccess } from "@sentinel/agent";
import { explore, type ExploreOptions } from "../src/explore.ts";
import { refOf, startFakeClaude, type FakeRequest, type Turn } from "../src/testing.ts";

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

/** The counter adds two instead of one, and a form has a field that hides its `name`. */
const COUNTER = `<h1>Counter</h1><p>Each press adds 1.</p>
  <form><input name="name" aria-label="Your name"></form>
  <p>Count: <span id="n">0</span></p>
  <button onclick="n.textContent = Number(n.textContent) + 2">Add</button>`;

async function run(script: Turn[], options: Partial<ExploreOptions> = {}, fake = {}) {
  const claude = await startFakeClaude(() => script, fake);
  onTestFinished(claude.close);
  const url = await serve((_, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<!doctype html><link rel="icon" href="data:,"><body>${COUNTER}</body>`);
  });
  const client = new Anthropic({
    baseURL: claude.url,
    apiKey: "test",
    authToken: null,
    maxRetries: 0,
  });
  const result = await explore({ url, budgetUsd: 5, client, ...options });
  return { ...result, requests: claude.requests };
}

const add: Turn = (page) => [["click", { ref: refOf(page, 'button "Add"'), double: false }]];
const report =
  (values = {}): Turn =>
  () => [
    [
      "report_bug",
      {
        title: "Adds two",
        expected: "Count: 1",
        actual: "Count: 2",
        basis: "The page says so",
        quote: "Each press adds 1.",
        evidence: ["Count: 2"],
        absent: [],
        ...values,
      },
    ],
  ];

function lastResults(request: FakeRequest) {
  const content = request.messages.at(-1)!.content;
  if (typeof content === "string") throw new Error("Expected tool results");
  return content.filter((block) => block.type === "tool_result");
}

describe("explore", () => {
  it("reports a problem that happens again in every replay", async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), "explore-"));
    onTestFinished(() => rm(outDir, { recursive: true, force: true }));
    const { findings, stats, summary } = await run([add, report()], { outDir });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      id: "F-1",
      kind: "wrong-behavior",
      message: "Adds two",
      instructions: ["Open /", 'Click "Add"'],
      reproduced: 3,
      status: "confirmed",
      judgment: { quote: "Each press adds 1.", evidence: ["Count: 2"] },
    });
    await access(path.join(outDir, "F-1.png"));
    expect(summary).toBe("Done.");
    expect(stats).toMatchObject({ stopped: "finished", turns: 3, rejected: 0 });
  });

  it("turns down claims that the page doesn't back up", async () => {
    const { findings, stats, requests } = await run([
      add,
      report({ evidence: ["Count: 7"] }),
      report({ quote: "Each press adds 3." }),
      report({ evidence: [] }),
      report({ absent: ["Counter"] }),
    ]);
    expect(findings).toEqual([]);
    expect(stats.rejected).toBe(4);
    expect(lastResults(requests[2])[0].content).toContain('"Count: 7" isn\'t on the page');
  });

  it("only opens pages of the app", async () => {
    const { log, requests } = await run([
      () => [["open_page", { path: "https://example.com/" }]],
      () => [["open_page", { path: "//example.com/" }]],
    ]);
    expect(log).toEqual(Array(2).fill("Failed: You can only open pages of this site."));
    expect(lastResults(requests[1])[0].is_error).toBe(true);
  });

  it("skips the rest of a turn after a failure, and answers every call", async () => {
    const { log, requests } = await run([
      (page) => [
        ["click", { ref: 99, double: false }],
        ["click", { ref: refOf(page, 'button "Add"'), double: false }],
      ],
    ]);
    expect(log).toEqual(["Failed: There is no [99] on the page."]);
    expect(lastResults(requests[1]).map((block) => block.is_error)).toEqual([true, true]);
  });

  it("only ever adds to the conversation", async () => {
    const { requests } = await run([add, add, report({ evidence: ["Count: 4"] })]);
    expect(requests).toHaveLength(4);
    for (const [index, request] of requests.slice(1).entries()) {
      const before = requests[index];
      expect(request.messages.slice(0, before.messages.length)).toEqual(before.messages);
      expect(request.tools).toEqual(before.tools);
      expect(request.system).toEqual(before.system);
    }
  });

  it("stops before it could go over budget, and asks to wrap up first", async () => {
    const usage = {
      input_tokens: 0,
      output_tokens: 5_000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    const { stats, requests } = await run(Array(50).fill(add), { budgetUsd: 0.5 }, { usage });
    expect(stats.stopped).toBe("budget");
    expect(stats.costUsd).toBeGreaterThan(0.3);
    expect(stats.costUsd).toBeLessThanOrEqual(0.5);
    const wrapUps = JSON.stringify(requests.at(-1)!.messages).split("Most of your budget").length;
    expect(wrapUps - 1).toBe(1);
  });

  it("runs nothing from a response that broke off, and can ask again", async () => {
    const click = (page: string) => ({
      type: "tool_use",
      id: "toolu_x",
      name: "click",
      input: { ref: refOf(page, 'button "Add"'), double: false },
    });
    let tries = 0;
    const { log, stats } = await run([
      (page) =>
        (tries += 1) === 1
          ? { stop_reason: "schema_enforcement_failed", content: [click(page)] }
          : { stop_reason: "max_tokens", content: [click(page)] },
    ]);
    expect(tries).toBe(2);
    expect(log).toEqual([]);
    expect(stats).toMatchObject({ stopped: "error", error: expect.stringContaining("max_tokens") });
  });

  it("keeps its findings when the model declines or the API fails", async () => {
    const declined = await run([add, report(), () => ({ stop_reason: "refusal", content: [] })]);
    expect(declined.findings).toHaveLength(1);
    expect(declined.stats.stopped).toBe("refused");

    const failure = { type: "error", error: { type: "invalid_request_error", message: "No luck" } };
    const failed = await run([add, report(), () => failure]);
    expect(failed.findings).toHaveLength(1);
    expect(failed.stats).toMatchObject({
      stopped: "error",
      error: expect.stringContaining("No luck"),
    });
  });

  it("can be cancelled", async () => {
    const controller = new AbortController();
    const cancel: Turn = () => {
      controller.abort(new Error("Cancelled"));
      return "Done.";
    };
    await expect(run([cancel], { signal: controller.signal })).rejects.toThrow();
  });
});

describe("checkAccess", () => {
  it("explains a rejected key", async () => {
    const url = await serve((_, response) => {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(`{"type":"error","error":{"type":"authentication_error","message":"no"}}`);
    });
    const client = new Anthropic({ baseURL: url, apiKey: "bad", authToken: null });
    await expect(checkAccess("m", client)).rejects.toThrow("key isn't valid");
  });
});

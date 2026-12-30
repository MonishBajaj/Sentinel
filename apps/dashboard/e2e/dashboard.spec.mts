import { createServer, type RequestListener } from "node:http";
import { expect, test as base, type Page } from "@playwright/test";
import {
  addFinding,
  connect,
  createProject,
  saveDiagnosis,
  saveFix,
  startRun as queueRun,
} from "@sentinel/db";

/** Adds `serve`, which starts a small site to test and stops it afterwards. */
const test = base.extend<{ serve: (handler: RequestListener) => Promise<string> }>({
  serve: async ({}, provide) => {
    const stops: (() => void)[] = [];
    await provide(async (handler) => {
      const server = createServer(handler);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      stops.push(() => {
        server.closeAllConnections();
        server.close();
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No port");
      return `http://127.0.0.1:${address.port}`;
    });
    stops.forEach((stop) => stop());
  },
});

async function addProject(page: Page, name: string, target: string) {
  await page.goto("/");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Address or folder").fill(target);
  await page.getByRole("button", { name: "Add project" }).click();
}

async function startRun(page: Page, name: string, target: string) {
  await addProject(page, name, target);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(page).toHaveURL(/\/runs\//);
}

test("runs a crawl, shows it live and keeps the evidence", async ({ page, serve }) => {
  const url = await serve((request, response) => {
    response.writeHead(request.url === "/broken" ? 500 : 200, { "Content-Type": "text/html" });
    response.end(`<link rel="icon" href="data:,"><h1>Site</h1><a href="/broken">Broken</a>`);
  });
  await startRun(page, "Live site", url);

  // The page is never reloaded, so all of this has to arrive over the live connection.
  await expect(page.getByText("Crawling")).toBeVisible();
  const finding = page.getByRole("article");
  await expect(finding).toContainText("GET /broken returned 500");
  await expect(finding).toContainText("Seen in 3 of 3 replays");
  await expect(finding.getByRole("listitem")).toHaveText(["Open /broken"]);
  await expect(page.getByText("Completed", { exact: true })).toBeVisible();
  await expect(page.getByText(/1 problem across 2 pages/)).toBeVisible();

  const image = finding.getByRole("img");
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);

  await page.getByRole("link", { name: "Live site" }).click();
  await expect(page.getByRole("row")).toHaveCount(2);
  // Started (link), status, problems, pages.
  const cells = page.getByRole("row").last().getByRole("cell");
  await expect(cells.nth(1)).toHaveText("Completed");
  await expect(cells.nth(2)).toHaveText("1");
  await expect(cells.nth(3)).toHaveText("2");
  await page.goto("/");
  await expect(page.getByRole("listitem").filter({ hasText: "Live site" }).last()).toContainText(
    "1 problem,",
  );
});

test("shows what the AI explorer found and why", async ({ page, serve }) => {
  const url = await serve((_, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<link rel="icon" href="data:,"><h1>Counter</h1><p>Each press adds 1.</p>
      <p>Count: <span id="n">0</span></p>
      <button onclick="n.textContent = Number(n.textContent) + 2">Add</button>`);
  });
  await startRun(page, "Counter", url);
  const finding = page.getByRole("article");
  await expect(finding).toContainText("Add counts two at a time");
  await expect(finding).toContainText("Wrong behavior");
  await expect(finding).toContainText("The count goes up by 1");
  await expect(finding).toContainText("Each press adds 1.");
  await expect(finding).toContainText("you decide whether it's wrong");
  await expect(finding.getByRole("listitem")).toHaveText(["Open /", 'Click "Add"']);

  const explorer = page.getByRole("region", { name: "AI explorer" });
  await expect(explorer).toContainText("It covered everything it set out to.");
  await expect(explorer).toContainText("I tested the counter.");
  await expect(explorer).toContainText("3 turns");
});

test("shows the likely cause, the failing test and the fix", async ({ page }) => {
  // Saved directly, because a real diagnosis needs the sandbox and its source code.
  const url = new URL(
    process.env.DATABASE_URL ?? "postgres://sentinel:sentinel@127.0.0.1:5433/sentinel",
  );
  url.pathname = "/sentinel_e2e";
  const db = connect(url.href);
  const project = await createProject(db, { name: "Diagnosed", url: "http://127.0.0.1:1" });
  const runId = await queueRun(db, project.id);
  const finding = {
    kind: "http-5xx" as const,
    target: "GET /x",
    message: "GET /x returned 500",
    page: "/x",
    steps: [{ type: "visit" as const, path: "/x" }],
    instructions: ["Open /x"],
    reproduced: 3,
    attempts: 3,
    status: "confirmed" as const,
  };
  await addFinding(db, runId, { ...finding, id: "F-1" });
  await addFinding(db, runId, { ...finding, id: "F-2" });
  await saveDiagnosis(db, runId, "F-1", {
    status: "explained",
    summary: "The size is missing for some items.",
    explanation: "The page reads it anyway.",
    causes: [{ file: "app/x.tsx", startLine: 4, endLine: 5, code: "const a = 1;\nconst b = 2;" }],
    test: {
      name: "x",
      source: `test('x') // ${"long ".repeat(60)}`,
      checkLines: [1],
      failure: "Not found",
      runs: 3,
    },
    costUsd: 0.1,
    turns: 3,
  });
  const reason = "The budget ran out.";
  await saveDiagnosis(db, runId, "F-2", { status: "unexplained", reason, costUsd: 0, turns: 0 });
  const shared = { costUsd: 0.1, turns: 3, attempts: 1 };
  await saveFix(db, runId, "F-1", {
    ...shared,
    status: "verified",
    summary: "Leave out a missing size",
    explanation: "",
    patch: `--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-old line\n+new line ${"long ".repeat(60)}\n`,
    files: ["x.txt"],
    originals: { "x.txt": "0906fbadffba7c7e7d20ac432b32475f96fbec30" },
    proof: { runs: 3, tests: { passed: 12, total: 12 }, crawl: { pages: 18, actions: 47 } },
  });
  await db.close();

  await page.goto(`/runs/${runId}`);
  const [explained, unexplained] = [
    page.getByRole("article").nth(0),
    page.getByRole("article").nth(1),
  ];
  await expect(explained).toContainText("The size is missing for some items.");
  await expect(explained).toContainText("app/x.tsx:4-5");
  await expect(explained.getByText("test('x')")).toBeHidden();
  await explained.getByText("Test that fails because of this (3 of 3 runs)").click();
  await expect(explained.getByText("test('x')")).toBeVisible();
  await expect(unexplained).toContainText(reason);

  await expect(explained).toContainText("Leave out a missing size");
  await expect(explained.getByText("+new line")).toBeVisible();
  await expect(explained).toContainText("12 of 12 of the app's own tests pass.");
  await expect(explained).toContainText("18 pages and 47 actions");
  await expect(unexplained).not.toContainText("fix");

  // Long lines of code scroll inside their box and don't push the card under the sidebar.
  const card = await explained.boundingBox();
  const sidebar = await page.getByRole("heading", { name: "Progress" }).boundingBox();
  expect(card!.x + card!.width).toBeLessThan(sidebar!.x);

  // Register and install the app, as on GitHub.
  await explained.getByRole("link", { name: "Connect GitHub" }).click();
  await page.getByRole("button", { name: "Create GitHub App" }).click();
  await expect(page.getByText("Sentinel for acme")).toBeVisible();
  await page.getByRole("link", { name: "Create" }).click();
  await page.getByRole("link", { name: "Install it on acme/shop" }).click();
  await page.getByRole("link", { name: "Install" }).click();
  await expect(page.getByText("Connected to acme/shop")).toBeVisible();

  await page.goto(`/runs/${runId}`);
  await expect(explained).toContainText("Ada <ada@example.com>");
  await explained.getByRole("button", { name: "Approve and open pull request" }).click();
  const link = explained.getByRole("link", { name: "Pull request #1" });
  await expect(link).toBeVisible();
  await page.reload();
  await page.goto((await link.getAttribute("href"))!);
  await expect(page.locator("body")).toContainText("Fix: Leave out a missing size");
  await expect(page.locator("body")).toContainText("+new line long");
});

test("ignores app registrations that it didn't ask for", async ({ page }) => {
  await page.goto("/github/callback?code=x&state=y");
  await expect(page.getByText("didn't match a request from this browser")).toBeVisible();
});

test("only answers to local host names", async ({ request }) => {
  const rebound = await request.get("/", { headers: { Host: "evil.example:4100" } });
  expect(rebound.status()).toBe(403);
});

test("cancels a run in progress", async ({ page, serve }) => {
  let visits = 0;
  const url = await serve((_, response) => {
    // Every page links to a new one and answers slowly, so the crawl can't finish early.
    visits += 1;
    setTimeout(() => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<link rel="icon" href="data:,"><a href="/${visits}">Next</a>`);
    }, 1_000);
  });
  await startRun(page, "Slow site", url);
  await expect(page.getByText("Crawling")).toBeVisible();
  await page.getByRole("button", { name: "Cancel run" }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
});

test("explains when the app isn't running", async ({ page }) => {
  await startRun(page, "Stopped site", "http://127.0.0.1:1");
  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByText("Is the app running?")).toBeVisible();
});

test("refuses sites on other computers and keeps what was typed", async ({ page }) => {
  await addProject(page, "Someone else", "https://example.com");
  await expect(page.getByRole("alert").filter({ hasText: "on this computer" })).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveValue("Someone else");
  await expect(page.getByLabel("Address or folder")).toHaveValue("https://example.com");
});

test("answers unknown and malformed links with a 404", async ({ page }) => {
  const missing = "00000000-0000-4000-8000-000000000000";
  for (const id of ["nonsense", missing]) {
    for (const path of [`/runs/${id}`, `/projects/${id}`, `/api/runs/${id}/events`]) {
      expect((await page.request.get(path)).status(), path).toBe(404);
    }
    expect((await page.request.get(`/api/evidence/${id}`)).status()).toBe(404);
  }
});

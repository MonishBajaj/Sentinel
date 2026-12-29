import { createServer, type RequestListener } from "node:http";
import { expect, test as base, type Page } from "@playwright/test";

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

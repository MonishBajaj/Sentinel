import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { crawl } from "../src/crawl.ts";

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

/** Serves pages by path. Anything else is a 404. */
function site(pages: Record<string, string>): Promise<string> {
  return serve((request, response) => {
    const page = pages[request.url ?? ""];
    const body = page ?? "Not found";
    response.writeHead(page === undefined ? 404 : 200, { "Content-Type": "text/html" });
    response.end(`<!doctype html><link rel="icon" href="data:,"><body>${body}</body>`);
  });
}

describe("crawl", () => {
  it("saves screenshots and clears old ones, but nothing else", async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), "crawl-"));
    onTestFinished(() => rm(outDir, { recursive: true, force: true }));
    await writeFile(path.join(outDir, "F-9.png"), "");
    await writeFile(path.join(outDir, "notes.txt"), "");
    const url = await site({ "/": `<a href="/gone">Gone</a>` });
    await crawl({ url, outDir });
    expect((await readdir(outDir)).sort()).toEqual(["F-1.png", "notes.txt"]);
  });

  it("finds nothing on a healthy site", async () => {
    const url = await site({
      "/": `<a href="/about">About</a><a href="https://example.com">Elsewhere</a>
            <button onclick="this.textContent = 'ok'">Press</button>`,
      "/about": "<p>About</p>",
    });
    const result = await crawl({ url });
    expect(result.findings).toEqual([]);
    expect(result.stats).toMatchObject({ pages: 2, actions: 1, states: 1 });
    expect(result.truncated).toBe(false);
  });

  it("finds broken links, missing images and console errors", async () => {
    const url = await site({
      "/": `<a href="/gone">Gone</a><img src="/gone.png">
            <button onclick="console.error('bad state')">Log</button>`,
    });
    const { findings } = await crawl({ url });
    expect(findings.map(({ kind, target }) => [kind, target]).sort()).toEqual([
      ["broken-link", "GET /gone"],
      ["console-error", "GET /gone.png"],
      ["console-error", "bad state"],
    ]);
  });

  it("follows pages that only an action leads to", async () => {
    const url = await site({
      "/": `<button onclick="location.href = '/hidden'">Go</button>`,
      "/hidden": `<button onclick="undefinedFunction()">Crash</button>`,
    });
    const { findings } = await crawl({ url });
    expect(findings).toMatchObject([
      {
        kind: "uncaught-exception",
        status: "confirmed",
        instructions: ["Open /hidden", 'Click "Crash"'],
      },
    ]);
  });

  it("explores again once the site remembers something, with full steps", async () => {
    const url = await site({
      "/": `<button onclick="localStorage.setItem('cart', '1')">Add</button><a href="/cart">Cart</a>`,
      "/cart": `<script>
        if (localStorage.getItem("cart")) document.body.innerHTML = '<button>Pay</button>';
        document.querySelector("button")?.addEventListener("click", () => { throw new Error("no card"); });
      </script>`,
    });
    const { findings } = await crawl({ url });
    expect(findings).toMatchObject([
      {
        message: "no card",
        status: "confirmed",
        instructions: ["Open /", 'Click "Add"', "Open /cart", 'Click "Pay"'],
      },
    ]);
  });

  it("labels a problem that doesn't repeat as flaky", async () => {
    let requests = 0;
    const url = await serve((request, response) => {
      const fail = request.url === "/api" && ++requests === 1;
      response.writeHead(fail ? 500 : 200, { "Content-Type": "text/html" });
      response.end(`<link rel="icon" href="data:,"><script>fetch("/api")</script>`);
    });
    const { findings } = await crawl({ url });
    expect(findings).toMatchObject([{ kind: "http-5xx", status: "flaky", reproduced: 0 }]);
  });

  it("reports one problem when a page fails to render", async () => {
    const url = await serve((_, response) => {
      response.writeHead(500, { "Content-Type": "text/html" });
      response.end(`<link rel="icon" href="data:,"><script>throw new Error("symptom")</script>`);
    });
    const { findings } = await crawl({ url });
    expect(findings.map((finding) => finding.kind)).toEqual(["http-5xx"]);
  });

  it("never contacts other sites", async () => {
    let contacted = 0;
    const other = await serve((_, response) => {
      contacted += 1;
      response.end();
    });
    const url = await site({
      "/": `<img src="${other}/x.png"><script>fetch("${other}/leak").catch(() => {})</script>`,
    });
    expect((await crawl({ url })).findings).toEqual([]);
    expect(contacted).toBe(0);
  });

  it("reports findings as they are confirmed", async () => {
    const url = await site({ "/": `<a href="/a">A</a><a href="/b">B</a>` });
    const live: string[] = [];
    const { findings } = await crawl({ url, onFinding: ({ id }) => void live.push(id) });
    expect(live.sort()).toEqual(findings.map((finding) => finding.id));
    expect(live).toHaveLength(2);
  });

  it("rejects when cancelled, without reporting half-checked findings", async () => {
    const controller = new AbortController();
    const url = await site({ "/": `<a href="/a">A</a><a href="/b">B</a>` });
    let reported = 0;
    const crawling = crawl({
      url,
      signal: controller.signal,
      onProgress: (message) => {
        if (message.startsWith("Replaying")) setTimeout(() => controller.abort(), 50);
      },
      onFinding: () => void (reported += 1),
    });
    await expect(crawling).rejects.toThrow("aborted");
    expect(reported).toBe(0);
  });

  it("fails when the app isn't running or stops partway", async () => {
    await expect(crawl({ url: "http://127.0.0.1:1" })).rejects.toThrow("Is the app running?");

    let requests = 0;
    const url = await serve((request, response) => {
      if (++requests > 3) return void request.socket.destroy();
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<link rel="icon" href="data:,"><button>A</button><button>B</button>`);
    });
    await expect(crawl({ url })).rejects.toThrow("stopped responding");
  });

  it("stops at its limits and says so", async () => {
    const url = await serve((request, response) => {
      const page = Number(request.url?.slice(1)) || 0;
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<link rel="icon" href="data:,"><a href="/${page + 1}">Next</a>`);
    });
    const result = await crawl({ url, maxPages: 5 });
    expect(result.stats.pages).toBe(5);
    expect(result.truncated).toBe(true);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mustDocker } from "../src/docker.ts";
import { CONTAINER_LABEL, ensureImage, runSandbox, serveApp } from "../src/sandbox.ts";
import type { SandboxLimits } from "../src/types.ts";
import { createRepo, manifest } from "./fixture.ts";

const caFile = process.env.SENTINEL_CA_FILE;

function sandbox(repoDir: string, limits: Partial<SandboxLimits> = {}, signal?: AbortSignal) {
  return runSandbox({ repoDir, appPath: ".", caFile, limits, signal });
}

function containers() {
  return mustDocker(["ps", "--all", "--quiet", `--filter=label=${CONTAINER_LABEL}`]);
}

const PROBE = `
const fs = require("node:fs");
const attempt = (action) => { try { action(); return "allowed"; } catch (error) { return error.code; } };
(async () => {
  const network = await fetch("https://registry.npmjs.org", { signal: AbortSignal.timeout(5000) })
    .then(() => "allowed", () => "blocked");
  const ip = await fetch("http://1.1.1.1", { signal: AbortSignal.timeout(5000) })
    .then(() => "allowed", () => "blocked");
  const server = require("node:http").createServer((_, response) => response.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const loopback = await fetch("http://127.0.0.1:" + server.address().port).then((r) => r.text());
  server.close();
  console.log("PROBE" + JSON.stringify({
    network, ip, loopback,
    user: process.getuid(),
    secret: process.env.SANDBOX_TEST_SECRET ?? null,
    envFile: fs.existsSync(".env"),
    installScriptRan: fs.existsSync("installed.txt"),
    dockerSocket: fs.existsSync("/var/run/docker.sock"),
    writeSystem: attempt(() => fs.writeFileSync("/usr/local/bin/x", "")),
    capabilities: /CapEff:\\s*(\\w+)/.exec(fs.readFileSync("/proc/self/status", "utf8"))[1],
  }));
})();
`;

describe.concurrent("sandbox", () => {
  beforeAll(async () => {
    process.env.SANDBOX_TEST_SECRET = "do-not-leak";
    // Build the image once, before the tests race to use it.
    await ensureImage(caFile);
  }, 180_000);

  afterAll(async () => {
    expect(await containers(), "no containers are left behind").toBe("");
  });

  it("isolates project code from the network, host and secrets", async () => {
    const repo = await createRepo({
      "package.json": manifest({
        postinstall: "node -e \"require('fs').writeFileSync('installed.txt', '')\"",
        build: "node probe.js",
        test: "node -e 0",
      }),
      ".env": "KEY=secret",
      "probe.js": PROBE,
    });
    const result = await sandbox(repo);
    expect(result.steps.map((step) => [step.name, step.status])).toEqual([
      ["install", "passed"],
      ["build", "passed"],
      ["test", "passed"],
    ]);
    const output = result.steps[1].output;
    expect(JSON.parse(output.slice(output.indexOf("PROBE") + 5))).toEqual({
      network: "blocked",
      ip: "blocked",
      loopback: "ok",
      user: 1000,
      secret: null,
      envFile: false,
      installScriptRan: false,
      dockerSocket: false,
      writeSystem: "EROFS",
      capabilities: "0000000000000000",
    });
  });

  it("reports a failing step and still runs the tests", async () => {
    const repo = await createRepo({
      "package.json": manifest({ build: "node -e 'throw Error(`broken`)'", test: "node -e 0" }),
    });
    const result = await sandbox(repo);
    expect(result.status).toBe("failed");
    expect(result.steps[1]).toMatchObject({ status: "failed", exitCode: 1 });
    expect(result.steps[1].output).toContain("broken");
    expect(result.steps[2].status).toBe("passed");
  });

  it("stops a step that runs too long", async () => {
    const repo = await createRepo({
      "package.json": manifest({
        build: "node -e 'setInterval(() => {}, 1e3)'",
        test: "node -e 0",
      }),
    });
    const result = await sandbox(repo, { stepTimeoutMs: 6_000 });
    expect(result.steps.map((step) => step.status)).toEqual(["passed", "timed-out", "skipped"]);
  });

  it("stops a step that uses too much memory", async () => {
    const hog = "const all = []; for (;;) all.push(Buffer.alloc(2e7, 1));";
    const repo = await createRepo({
      "package.json": manifest({ build: "node hog.js", test: "node -e 0" }),
      "hog.js": hog,
    });
    const result = await sandbox(repo, { memoryMb: 384 });
    expect(result.steps.map((step) => step.status)).toEqual(["passed", "out-of-memory", "skipped"]);
  });

  it("limits the number of processes", async () => {
    const repo = await createRepo({
      "package.json": manifest({ build: "node fork.js" }),
      "fork.js": `
        const { spawn } = require("node:child_process");
        let refused = 0;
        const children = Array.from({ length: 200 }, () => spawn("sleep", ["30"]).on("error", () => refused++));
        setTimeout(() => {
          children.forEach((child) => child.kill());
          console.log(refused > 0 ? "LIMITED" : "UNLIMITED");
        }, 500);
      `,
    });
    const result = await sandbox(repo, { processes: 100 });
    expect(result.steps[1].output).toContain("\nLIMITED");
  });

  it("serves an app through the tunnel while it stays offline", async () => {
    const repo = await createRepo({
      "package.json": manifest({ start: "node server.js" }),
      "server.js": `
        require("node:http").createServer(async (request, response) => {
          if (request.url === "/network") {
            const online = await fetch("http://1.1.1.1", { signal: AbortSignal.timeout(3000) })
              .then(() => "online", () => "offline");
            return response.end(online);
          }
          console.log("got " + request.url);
          request.pipe(response);
        }).listen(process.env.PORT);
      `,
    });
    const app = await serveApp({ repoDir: repo, appPath: ".", caFile });
    try {
      // Large, parallel and different, so mixed-up connections would be noticed.
      const bodies = ["a", "b", "c", "d"].map((letter) => letter.repeat(3_000_000));
      const echoes = await Promise.all(
        bodies.map(async (body) =>
          (await fetch(`${app.url}/echo`, { method: "POST", body })).text(),
        ),
      );
      expect(echoes.every((echo, index) => echo === bodies[index])).toBe(true);
      expect(await (await fetch(`${app.url}/network`)).text()).toBe("offline");
      expect(await app.logs()).toContain("got /echo");
    } finally {
      await app.close();
    }
    await expect(fetch(app.url)).rejects.toThrow();
  });

  it("serves an app with replaced files, even if its tests fail", async () => {
    const repo = await createRepo({
      "package.json": manifest({ start: "node server.js", test: "node -e 'process.exit(1)'" }),
      "server.js": `
        const text = require("./text.js");
        require("node:http").createServer((_, response) => response.end(text))
          .listen(process.env.PORT);
      `,
      "text.js": "module.exports = 'old';",
    });
    const files = { "text.js": "module.exports = 'new';" };
    const app = await serveApp({ repoDir: repo, appPath: ".", caFile, files, test: true });
    try {
      expect(await (await fetch(app.url)).text()).toBe("new");
      expect(app.steps.at(-1)).toMatchObject({ name: "test", status: "failed" });
    } finally {
      await app.close();
    }
  });

  it("explains why an app didn't start", async () => {
    const repo = await createRepo({
      "package.json": manifest({ start: "node -e 'throw Error(`no database`)'" }),
    });
    await expect(
      serveApp({ repoDir: repo, appPath: ".", caFile, limits: { stepTimeoutMs: 4_000 } }),
    ).rejects.toThrow("no database");
  });

  it("cleans up when cancelled", async () => {
    const repo = await createRepo({
      "package.json": manifest({ build: "node -e 'setInterval(() => {}, 1e3)'" }),
    });
    await expect(sandbox(repo, {}, AbortSignal.timeout(5_000))).rejects.toThrow();
  });
});

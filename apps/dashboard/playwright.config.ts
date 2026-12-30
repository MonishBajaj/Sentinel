import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const PORT = 4100;
const FAKE_CLAUDE_PORT = 4101;
const FAKE_GITHUB_PORT = 4102;
/** Holds a small local repository and the settings of the GitHub App. */
const githubDir = path.join(tmpdir(), "sentinel-e2e-github");
// A separate database, so the tests never touch real projects.
const url = new URL(
  process.env.DATABASE_URL ?? "postgres://sentinel:sentinel@127.0.0.1:5433/sentinel",
);
url.pathname = "/sentinel_e2e";
const env = { DATABASE_URL: url.href };

export default defineConfig({
  testDir: "./e2e",
  timeout: 45_000,
  expect: { timeout: 20_000 },
  // One worker process handles the runs, so parallel tests would only wait for each other.
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "off" },
  webServer: [
    {
      command: `pnpm --filter @sentinel/db run setup && pnpm exec next start --hostname 127.0.0.1 --port ${PORT}`,
      url: `http://127.0.0.1:${PORT}`,
      env: {
        ...env,
        SENTINEL_REPO_DIR: path.join(githubDir, "repo"),
        SENTINEL_CONFIG_DIR: path.join(githubDir, "config"),
        SENTINEL_GITHUB_API: `http://127.0.0.1:${FAKE_GITHUB_PORT}`,
        SENTINEL_GITHUB_URL: `http://127.0.0.1:${FAKE_GITHUB_PORT}`,
      },
    },
    {
      command: `node e2e/fake-github.mts ${FAKE_GITHUB_PORT} "${githubDir}"`,
      wait: { stdout: /ready/ },
    },
    {
      command: `node e2e/fake-claude.mts ${FAKE_CLAUDE_PORT}`,
      wait: { stdout: /ready/ },
    },
    {
      command: "node ../worker/src/main.ts",
      wait: { stdout: /waiting for runs/ },
      env: {
        ...env,
        // The AI explorer talks to a script, never to the real API.
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAKE_CLAUDE_PORT}`,
        ANTHROPIC_API_KEY: "test",
        SENTINEL_AI_BUDGET: "1",
      },
    },
  ],
});

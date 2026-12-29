import { defineConfig } from "@playwright/test";

const PORT = 4100;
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
      env,
    },
    {
      command: "node ../worker/src/main.ts",
      wait: { stdout: /waiting for runs/ },
      env,
    },
  ],
});

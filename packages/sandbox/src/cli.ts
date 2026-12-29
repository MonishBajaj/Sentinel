import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { runSandbox } from "./sandbox.ts";
import type { StepResult } from "./types.ts";

const USAGE = `Usage: pnpm sandbox <app> [options]

Installs, builds and tests an app inside a locked-down Docker container.

Options:
  --out <file>       Write the full result as JSON
  --timeout <sec>    Time limit for each step (default 180)
  --memory <mb>      Memory limit (default 2048)
  --help             Show this message

Exit codes: 0 passed, 1 the app failed, 2 the sandbox couldn't run.
Set SENTINEL_CA_FILE to a PEM file if you're behind a TLS-inspecting proxy.`;

function findRepo(start: string): string {
  let dir = start;
  while (!existsSync(path.join(dir, "pnpm-lock.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`No pnpm-lock.yaml found in or above ${start}`);
    dir = parent;
  }
  return dir;
}

function positive(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`--${name} needs a positive number`);
  return number;
}

function printStep(step: StepResult) {
  const seconds = `${(step.durationMs / 1000).toFixed(1)}s`;
  const tests = step.tests ? `  ${step.tests.passed}/${step.tests.total} tests passed` : "";
  const time = step.status === "skipped" ? step.output : seconds;
  console.log(`${step.name.padEnd(8)} ${step.status.padEnd(14)} ${time}${tests}`);
  if (step.status === "passed" || step.status === "skipped") return;

  if (step.tests?.failures.length) {
    for (const failure of step.tests.failures) {
      console.log(`\n  ${failure.file} > ${failure.name}`);
      console.log(`  ${failure.message.split("\n")[0]}`);
    }
    console.log();
  } else {
    console.log(`\n${step.output.split("\n").slice(-20).join("\n")}\n`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      timeout: { type: "string" },
      memory: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help || positionals.length !== 1) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }

  const timeout = positive(values.timeout, "timeout");
  const memoryMb = positive(values.memory, "memory");
  const appDir = path.resolve(positionals[0]);
  const repoDir = findRepo(appDir);
  const controller = new AbortController();
  for (const event of ["SIGINT", "SIGTERM"] as const) {
    process.once(event, () => controller.abort(new Error("Cancelled.")));
  }

  const result = await runSandbox({
    repoDir,
    appPath: path.relative(repoDir, appDir) || ".",
    caFile: process.env.SENTINEL_CA_FILE,
    limits: {
      ...(timeout && { stepTimeoutMs: timeout * 1000 }),
      ...(memoryMb && { memoryMb }),
    },
    signal: controller.signal,
    onStep: printStep,
  });
  if (values.out) await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${result.app}: ${result.status} in ${(result.durationMs / 1000).toFixed(1)}s`);
  process.exitCode = result.status === "passed" ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
});

import { spawn } from "node:child_process";
import type { Readable } from "node:stream";

const MAX_OUTPUT = 20_000;

export interface CommandResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
}

export interface CommandOptions {
  input?: Readable;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutput?: number;
}

/**
 * Runs the Docker CLI and keeps only the end of its output, so a noisy or
 * hostile process can't fill the host's memory.
 *
 * A timeout stops the CLI, not the process inside the container. The caller has
 * to remove the container.
 */
export function docker(args: string[], options: CommandOptions = {}): Promise<CommandResult> {
  const { input, timeoutMs, signal, maxOutput = MAX_OUTPUT } = options;
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      signal,
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const append = (chunk: string) => {
      output = (output + chunk).slice(-maxOutput);
    };
    child.stdout!.setEncoding("utf8").on("data", append);
    child.stderr!.setEncoding("utf8").on("data", append);

    if (input && child.stdin) {
      // If the container side exits early, its exit code reports the problem.
      child.stdin.on("error", () => {});
      input.pipe(child.stdin);
    }

    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, timeoutMs)
      : undefined;

    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? new Error("Docker isn't installed.") : error);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, output, timedOut });
    });
  });
}

/** Runs a Docker command that must succeed for the sandbox to be usable. */
export async function mustDocker(args: string[], options?: CommandOptions): Promise<string> {
  const result = await docker(args, options);
  if (result.exitCode !== 0) {
    throw new Error(`docker ${args[0]} failed:\n${result.output.trim()}`);
  }
  return result.output.trim();
}

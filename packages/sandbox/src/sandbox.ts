import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { docker, mustDocker } from "./docker.ts";
import { createSnapshot, inspectApp } from "./snapshot.ts";
import { parseVitestReport } from "./vitest-report.ts";
import type {
  SandboxLimits,
  SandboxOptions,
  SandboxResult,
  StepName,
  StepResult,
  StepStatus,
} from "./types.ts";

export const DEFAULT_LIMITS: SandboxLimits = {
  memoryMb: 2048,
  cpus: 2,
  processes: 512,
  stepTimeoutMs: 180_000,
};

export const CONTAINER_LABEL = "sentinel.sandbox";

const packageDir = path.resolve(import.meta.dirname, "..");
const REPO = "/workspace/repo";
const REPORT = "/workspace/vitest-report.json";
const CA = "/workspace/ca.pem";
const MAX_REPORT = 5_000_000;

// The complete environment of every step. Nothing is inherited from the host.
const ENVIRONMENT = {
  CI: "1",
  HOME: "/workspace/home",
  NEXT_TELEMETRY_DISABLED: "1",
  NO_COLOR: "1",
  npm_config_manage_package_manager_versions: "false",
  npm_config_package_manager_strict: "false",
  npm_config_store_dir: "/workspace/store",
};

/** Builds the sandbox image the first time, and again whenever the Dockerfile changes. */
export async function ensureImage(caFile?: string, signal?: AbortSignal): Promise<string> {
  const dockerfile = path.join(packageDir, "Dockerfile");
  const hash = createHash("sha256").update(await readFile(dockerfile));
  const image = `sentinel-sandbox:${hash.digest("hex").slice(0, 12)}`;
  if ((await docker(["image", "inspect", image], { signal })).exitCode === 0) return image;

  const secret = caFile ? ["--secret", `id=ca,src=${path.resolve(caFile)}`] : [];
  // The Dockerfile copies nothing, so it's sent on stdin with no build context.
  await mustDocker(["build", ...secret, "--tag", image, "-"], {
    input: createReadStream(dockerfile),
    signal,
  });
  return image;
}

async function startContainer(name: string, image: string, limits: SandboxLimits) {
  // Not cancellable: stopping the CLI midway could leave a container nobody removes.
  await mustDocker([
    "run",
    "--detach",
    "--init",
    `--name=${name}`,
    `--label=${CONTAINER_LABEL}`,
    "--network=bridge",
    "--read-only",
    "--mount=type=volume,dst=/workspace",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=256m",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    `--memory=${limits.memoryMb}m`,
    `--memory-swap=${limits.memoryMb}m`,
    `--cpus=${limits.cpus}`,
    `--pids-limit=${limits.processes}`,
    ...Object.entries(ENVIRONMENT).map(([key, value]) => `--env=${key}=${value}`),
    image,
    "sleep",
    "infinity",
  ]);
}

async function copyIn(name: string, dir: string, signal?: AbortSignal) {
  // COPYFILE_DISABLE stops macOS from adding "._" metadata files.
  const tar = spawn("tar", ["-cf", "-", "-C", dir, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const packed = new Promise<void>((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}`)),
    );
  });
  const unpack = `mkdir -p ${REPO} && tar -xf - --no-same-owner -C ${REPO}`;
  await Promise.all([
    packed,
    mustDocker(["exec", "--interactive", name, "sh", "-c", unpack], { input: tar.stdout, signal }),
  ]);
}

/**
 * Installs, builds and tests an app inside a locked-down container.
 *
 * The network is on only while packages download, and install scripts are off, so
 * no code from the project or its dependencies runs until the network is gone.
 *
 * A failing app is a normal result. This throws only when the sandbox itself fails.
 */
export async function runSandbox(options: SandboxOptions): Promise<SandboxResult> {
  const { repoDir, caFile, signal, onStep } = options;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const started = performance.now();
  const app = await inspectApp(repoDir, options.appPath);
  const appDir = path.posix.join(REPO, app.appPath);
  const name = `sentinel-${randomUUID()}`;
  const steps: StepResult[] = [];
  let stopped: string | undefined;

  const record = (step: StepResult) => {
    steps.push(step);
    onStep?.(step);
    return step;
  };

  const skip = (step: StepName, reason: string) =>
    record({ name: step, status: "skipped", exitCode: null, durationMs: 0, output: reason });

  const run = async (step: StepName, command: string[], workdir = appDir, env: string[] = []) => {
    const begun = performance.now();
    const result = await docker(
      ["exec", `--workdir=${workdir}`, ...env.map((entry) => `--env=${entry}`), name, ...command],
      { timeoutMs: limits.stepTimeoutMs, signal },
    );

    let status: StepStatus = result.exitCode === 0 ? "passed" : "failed";
    if (result.timedOut) {
      status = "timed-out";
    } else if (status === "failed") {
      const state = await mustDocker(["inspect", "--format={{.State.OOMKilled}}", name], {
        signal,
      });
      if (state === "true") status = "out-of-memory";
    }
    // After either of these the container may hold runaway or missing processes.
    if (status === "timed-out" || status === "out-of-memory") {
      stopped = `The ${step} step ${status === "timed-out" ? "timed out" : "ran out of memory"}.`;
      await mustDocker(["kill", name], { signal });
    }

    const report: StepResult = {
      name: step,
      status,
      exitCode: result.timedOut ? null : result.exitCode,
      durationMs: Math.round(performance.now() - begun),
      output: result.output.trim(),
    };
    if (step === "test" && app.usesVitest && !stopped) {
      const json = await docker(["exec", name, "head", "-c", String(MAX_REPORT), REPORT], {
        maxOutput: MAX_REPORT,
        signal,
      });
      const tests = json.exitCode === 0 ? parseVitestReport(json.output, appDir) : undefined;
      if (tests) report.tests = tests;
    }
    return record(report);
  };

  const snapshot = await mkdtemp(path.join(tmpdir(), "sentinel-"));
  try {
    await createSnapshot(repoDir, app.appPath, snapshot);
    const image = await ensureImage(caFile, signal);
    await startContainer(name, image, limits);
    await copyIn(name, snapshot, signal);
    if (caFile) {
      await mustDocker(["exec", "--interactive", name, "sh", "-c", `cat > ${CA}`], {
        input: createReadStream(caFile),
        signal,
      });
    }

    const install = await run(
      "install",
      [
        "pnpm",
        ...(app.appPath === "." ? [] : [`--filter=./${app.appPath}`, "--fail-if-no-match"]),
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        "--ignore-pnpmfile",
      ],
      REPO,
      caFile ? [`NODE_EXTRA_CA_CERTS=${CA}`] : [],
    );

    if (install.status !== "passed") {
      skip("build", "Packages didn't install.");
      skip("test", "Packages didn't install.");
    } else {
      await mustDocker(["network", "disconnect", "bridge", name], { signal });

      if (app.hasBuild) await run("build", ["pnpm", "run", "build"]);
      else skip("build", "The app has no build script.");

      const vitest = ["pnpm", "exec", "vitest", "run", "--reporter=json", `--outputFile=${REPORT}`];
      if (stopped) skip("test", stopped);
      else if (app.usesVitest) await run("test", vitest);
      else if (app.hasTest) await run("test", ["pnpm", "run", "test"]);
      else skip("test", "The app has no tests.");
    }
  } finally {
    // No abort signal here: cleanup has to run after a cancelled run too.
    await docker(["rm", "--force", "--volumes", name]);
    await rm(snapshot, { recursive: true, force: true });
  }

  const ok = steps.every((step) => step.status === "passed" || step.status === "skipped");
  return {
    app: app.appPath,
    status: ok ? "passed" : "failed",
    limits,
    durationMs: Math.round(performance.now() - started),
    steps,
  };
}

import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { docker, mustDocker } from "./docker.ts";
import { createSnapshot, inspectApp, replaceFiles, type AppInfo } from "./snapshot.ts";
import { openTunnel, type Tunnel } from "./tunnel.ts";
import { parseVitestReport } from "./vitest-report.ts";
import type {
  SandboxLimits,
  SandboxOptions,
  SandboxResult,
  ServedApp,
  ServeOptions,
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

/** The app itself is at fault, and not the sandbox. */
export class AppError extends Error {
  /** Missing if it built but didn't start. */
  readonly step?: StepName;

  constructor(message: string, step?: StepName) {
    super(message);
    this.step = step;
  }
}

const packageDir = path.resolve(import.meta.dirname, "..");
const REPO = "/workspace/repo";
const REPORT = "/workspace/vitest-report.json";
const CA = "/workspace/ca.pem";
const AGENT_DIR = "/workspace/agent";
const SERVER_LOG = "/workspace/server.log";
const PORT = 3000;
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

async function copyIn(
  name: string,
  dir: string,
  target: string,
  signal?: AbortSignal,
  files = ["."],
) {
  // COPYFILE_DISABLE stops macOS from adding "._" metadata files.
  const tar = spawn("tar", ["-cf", "-", "-C", dir, ...files], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const packed = new Promise<void>((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}`)),
    );
  });
  const unpack = `mkdir -p ${target} && tar -xf - --no-same-owner -C ${target}`;
  await Promise.all([
    packed,
    mustDocker(["exec", "--interactive", name, "sh", "-c", unpack], { input: tar.stdout, signal }),
  ]);
}

interface Session {
  app: AppInfo;
  name: string;
  limits: SandboxLimits;
  steps: StepResult[];
  /** Set once a step has forced the container to stop. */
  stopped: string | undefined;
  run: (step: StepName, command: string[], workdir?: string, env?: string[]) => Promise<StepResult>;
  skip: (step: StepName, reason: string) => void;
  close: () => Promise<void>;
}

/**
 * Starts a container holding a copy of the app, installs its packages, takes the
 * network away and builds it.
 *
 * The network is on only while packages download, and install scripts are off, so
 * no code from the project or its dependencies runs until the network is gone.
 */
async function openSession(options: SandboxOptions): Promise<Session> {
  const { repoDir, caFile, signal, onStep } = options;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const app = await inspectApp(repoDir, options.appPath);
  const appDir = path.posix.join(REPO, app.appPath);
  const name = `sentinel-${randomUUID()}`;

  const record = (step: StepResult) => {
    session.steps.push(step);
    onStep?.(step);
    return step;
  };

  const session: Session = {
    app,
    name,
    limits,
    steps: [],
    stopped: undefined,

    skip(step, reason) {
      record({ name: step, status: "skipped", exitCode: null, durationMs: 0, output: reason });
    },

    async run(step, command, workdir = appDir, env = []) {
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
        const reason = status === "timed-out" ? "timed out" : "ran out of memory";
        session.stopped = `The ${step} step ${reason}.`;
        await mustDocker(["kill", name], { signal });
      }

      const report: StepResult = {
        name: step,
        status,
        exitCode: result.timedOut ? null : result.exitCode,
        durationMs: Math.round(performance.now() - begun),
        output: result.output.trim(),
      };
      if (step === "test" && app.usesVitest && !session.stopped) {
        const json = await docker(["exec", name, "head", "-c", String(MAX_REPORT), REPORT], {
          maxOutput: MAX_REPORT,
          signal,
        });
        const tests = json.exitCode === 0 ? parseVitestReport(json.output, appDir) : undefined;
        if (tests) report.tests = tests;
      }
      return record(report);
    },

    // No abort signal here: cleanup has to run after a cancelled run too.
    async close() {
      await docker(["rm", "--force", "--volumes", name]);
    },
  };

  const snapshot = await mkdtemp(path.join(tmpdir(), "sentinel-"));
  try {
    await createSnapshot(repoDir, app.appPath, snapshot);
    if (options.files) await replaceFiles(path.join(snapshot, app.appPath), options.files);
    const image = await ensureImage(caFile, signal);
    await startContainer(name, image, limits);
    await copyIn(name, snapshot, REPO, signal);
    if (caFile) {
      await mustDocker(["exec", "--interactive", name, "sh", "-c", `cat > ${CA}`], {
        input: createReadStream(caFile),
        signal,
      });
    }

    const install = await session.run(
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
      session.stopped ??= "Packages didn't install.";
      session.skip("build", session.stopped);
      return session;
    }

    await mustDocker(["network", "disconnect", "bridge", name], { signal });
    if (app.hasBuild) await session.run("build", ["pnpm", "run", "build"]);
    else session.skip("build", "The app has no build script.");
    return session;
  } catch (error) {
    await session.close();
    throw error;
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
}

/** Runs the app's own tests, if it has any and still can. */
async function runTests(session: Session) {
  const { app } = session;
  const vitest = ["pnpm", "exec", "vitest", "run", "--reporter=json", `--outputFile=${REPORT}`];
  if (session.stopped) session.skip("test", session.stopped);
  else if (app.usesVitest) await session.run("test", vitest);
  else if (app.hasTest) await session.run("test", ["pnpm", "run", "test"]);
  else session.skip("test", "The app has no tests.");
}

/**
 * Installs, builds and tests an app inside a locked-down container.
 * A failing app is a normal result. This throws only when the sandbox itself fails.
 */
export async function runSandbox(options: SandboxOptions): Promise<SandboxResult> {
  const started = performance.now();
  const session = await openSession(options);
  const { app, limits, steps } = session;
  try {
    await runTests(session);
  } finally {
    await session.close();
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

/**
 * Installs, builds and starts an app inside a locked-down container, and returns a
 * local URL for it. The container stays offline. The caller must call `close`.
 * Throws an `AppError` if the app is why it can't be served.
 */
export async function serveApp(options: ServeOptions): Promise<ServedApp> {
  const { signal } = options;
  const session = await openSession(options);
  const { app, name, limits, steps } = session;
  let tunnel: Tunnel | undefined;

  const close = async () => {
    tunnel?.close();
    await session.close();
  };
  const logs = async () =>
    (await docker(["exec", name, "tail", "--bytes=20000", SERVER_LOG])).output.trim();

  try {
    const broken = steps.find((step) => step.status !== "passed" && step.status !== "skipped");
    if (broken) {
      throw new AppError(
        `The ${broken.name} step ${broken.status}:\n${broken.output}`,
        broken.name,
      );
    }
    if (!app.hasStart) throw new AppError("The app has no start script.");
    if (options.test) await runTests(session);
    if (session.stopped) throw new AppError(session.stopped, "test");

    const start = `exec pnpm run start > ${SERVER_LOG} 2>&1`;
    const workdir = path.posix.join(REPO, app.appPath);
    await mustDocker(
      ["exec", "--detach", `--workdir=${workdir}`, `--env=PORT=${PORT}`, name, "sh", "-c", start],
      { signal },
    );
    await copyIn(name, import.meta.dirname, AGENT_DIR, signal, ["frames.ts", "tunnel-agent.ts"]);
    tunnel = await openTunnel(name, PORT, `${AGENT_DIR}/tunnel-agent.ts`);

    const deadline = performance.now() + Math.min(limits.stepTimeoutMs, 60_000);
    while (!(await responds(tunnel.url))) {
      signal?.throwIfAborted();
      if (performance.now() > deadline) {
        throw new AppError(`The app didn't start listening on port ${PORT}:\n${await logs()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return { url: tunnel.url, steps, logs, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function responds(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "manual" });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

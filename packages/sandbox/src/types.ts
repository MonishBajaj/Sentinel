export type StepName = "install" | "build" | "test";

export type StepStatus = "passed" | "failed" | "timed-out" | "out-of-memory" | "skipped";

export interface TestFailure {
  name: string;
  file: string;
  message: string;
}

export interface TestReport {
  total: number;
  passed: number;
  failed: number;
  failures: TestFailure[];
}

export interface StepResult {
  name: StepName;
  status: StepStatus;
  exitCode: number | null;
  durationMs: number;
  /** The end of the combined stdout and stderr. For skipped steps, the reason. */
  output: string;
  /** Present when the app uses Vitest and it produced a readable report. */
  tests?: TestReport;
}

export interface SandboxLimits {
  memoryMb: number;
  cpus: number;
  processes: number;
  stepTimeoutMs: number;
}

export interface SandboxOptions {
  /** Directory that holds pnpm-lock.yaml. */
  repoDir: string;
  /** App directory relative to repoDir. Use "." for a single-package repo. */
  appPath: string;
  limits?: Partial<SandboxLimits>;
  /** Extra CA certificate for package downloads behind a TLS-inspecting proxy. */
  caFile?: string;
  signal?: AbortSignal;
  onStep?: (step: StepResult) => void;
  /** New contents for files the app already has, by path within the app. The repo isn't touched. */
  files?: Record<string, string>;
}

export interface ServeOptions extends SandboxOptions {
  /** Also run the app's tests, before it starts. Failing tests don't stop it. */
  test?: boolean;
}

export interface SandboxResult {
  app: string;
  status: "passed" | "failed";
  limits: SandboxLimits;
  durationMs: number;
  steps: StepResult[];
}

export interface ServedApp {
  url: string;
  steps: StepResult[];
  /** The end of the server's own output, such as stack traces for 500 responses. */
  logs: () => Promise<string>;
  close: () => Promise<void>;
}

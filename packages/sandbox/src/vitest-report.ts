import type { TestFailure, TestReport } from "./types.ts";

const MAX_FAILURES = 50;
const MAX_MESSAGE = 4_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_MESSAGE) : "";
}

/**
 * Reads Vitest's JSON report. The report was written by code we don't trust, so
 * every field is checked and capped. Returns undefined if it isn't usable.
 */
export function parseVitestReport(json: string, appDir: string): TestReport | undefined {
  let report: unknown;
  try {
    report = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isRecord(report) || !Array.isArray(report.testResults)) return undefined;

  const result: TestReport = { total: 0, passed: 0, failed: 0, failures: [] };
  const addFailure = (failure: TestFailure) => {
    result.failed += 1;
    if (result.failures.length < MAX_FAILURES) result.failures.push(failure);
  };

  for (const file of records(report.testResults)) {
    const name = text(file.name).replace(`${appDir}/`, "");
    const tests = records(file.assertionResults);
    for (const test of tests) {
      result.total += 1;
      if (test.status === "passed") result.passed += 1;
      if (test.status === "failed") {
        const messages = Array.isArray(test.failureMessages) ? test.failureMessages : [];
        addFailure({ name: text(test.fullName), file: name, message: text(messages[0]) });
      }
    }
    // A file that crashes while loading fails without reporting any tests.
    if (file.status === "failed" && tests.length === 0) {
      result.total += 1;
      addFailure({ name: "(file failed to load)", file: name, message: text(file.message) });
    }
  }
  return result;
}

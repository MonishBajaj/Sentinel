import type { Judgment } from "@sentinel/crawler";
import type { Diagnosis } from "@sentinel/diagnosis/types";
import type { Fix } from "@sentinel/fixer/types";

const MAX_TITLE = 100;
const MAX_PARAGRAPH = 2_000;
const MAX_CODE = 20_000;
const GAP = "\u200b";

export interface Proposal {
  finding: {
    id: string;
    label: string;
    message: string;
    instructions: string[];
    reproduced: number;
    attempts: number;
    judgment?: Judgment | null;
  };
  diagnosis: Extract<Diagnosis, { status: "explained" }>;
  fix: Extract<Fix, { status: "verified" }>;
}

/**
 * Makes text from a model or a tested page harmless on GitHub, where "@name" notifies a
 * person, "fixes #1" closes an issue on merge, and hidden characters can disguise text.
 */
function neutralize(text: string, max: number): string {
  const line = text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .trim();
  const short = line.length > max ? `${line.slice(0, max - 3)}...` : line;
  return short
    .replace(/[@#]/g, `$&${GAP}`)
    .replace(/\b(gh)-/gi, `$1${GAP}-`)
    .replace(/:\/\//g, `:${GAP}//`)
    .replace(/\bwww\./gi, `www${GAP}.`);
}

/** The same, with nothing left that Markdown or HTML would act on. */
export function plain(text: string): string {
  return neutralize(text, MAX_PARAGRAPH)
    .replace(/&/g, "&amp;")
    .replace(/[\\`*_[\]<>|~!]/g, "\\$&");
}

/** A code block that its content can't end early. */
export function codeBlock(code: string, language = ""): string {
  const text = code.length > MAX_CODE ? `${code.slice(0, MAX_CODE)}\n(cut off)` : code;
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text.trimEnd()}\n${fence}`;
}

export function title({ fix }: Proposal): string {
  return neutralize(`Fix: ${fix.summary}`, MAX_TITLE);
}

export function commitMessage(proposal: Proposal): string {
  return `${title(proposal)}\n\n${neutralize(proposal.diagnosis.summary, MAX_PARAGRAPH)}`;
}

export function description({ finding, diagnosis, fix }: Proposal): string {
  const { judgment } = finding;
  const { runs, tests, crawl } = fix.proof;
  return [
    "## Problem",
    `${plain(finding.message)}\n\nSeen in ${finding.reproduced} of ${finding.attempts} replays.`,
    judgment &&
      `- Expected: ${plain(judgment.expected)}\n- Actual: ${plain(judgment.actual)}\n- Why it's wrong: ${plain(judgment.basis)}`,
    finding.instructions.map((text, index) => `${index + 1}. ${plain(text)}`).join("\n"),
    "## Cause",
    plain(diagnosis.summary),
    plain(diagnosis.explanation),
    "## Fix",
    plain(fix.summary),
    plain(fix.explanation),
    "## Checks",
    [
      `- The test below failed ${runs} of ${runs} times without this change, and passed ${runs} of ${runs} times with it.`,
      tests && `- ${tests.passed} of ${tests.total} of the app's own tests pass.`,
      `- A crawl of ${crawl.pages} pages and ${crawl.actions} actions found no new problems.`,
    ]
      .filter(Boolean)
      .join("\n"),
    "These ran in a sandbox, on the code as it was on the computer that runs Sentinel.",
    `<details>\n<summary>The test (Playwright)</summary>\n\n${codeBlock(diagnosis.test.source, "ts")}\n\n</details>`,
    "---",
    "Sentinel opened this pull request after a person approved the fix. AI wrote the change and this description, so review it like any other pull request.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

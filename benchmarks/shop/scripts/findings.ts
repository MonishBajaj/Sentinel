import type Anthropic from "@anthropic-ai/sdk";
import { crawl, type Finding } from "@sentinel/crawler";
import { explore } from "@sentinel/explorer";
import { CLAIMS } from "./explore-script.ts";
import type { Bug } from "./shops.ts";

/** Pairs every bug with the finding that reports it. */
function pair(bugs: Bug[], findings: Finding[]): Map<string, Finding> {
  const pairs = new Map<string, Finding>();
  for (const { id, detect } of bugs) {
    const finding = findings.find(({ kind, target, message }) =>
      detect
        ? kind === detect.kind && target.includes(detect.target)
        : message === CLAIMS[id].title,
    );
    if (!finding) throw new Error(`Nothing reported ${id}, so it can't be diagnosed.`);
    pairs.set(id, finding);
  }
  return pairs;
}

/**
 * Finds every bug with the crawler and with a script that stands in for the AI explorer.
 * `scripted` has to answer the explorer with `REAL_CLAIMS`.
 */
export async function reproduceBugs(bugs: Bug[], url: string, scripted: Anthropic) {
  const { findings, paths } = await crawl({ url });
  const explored = await explore({ url, budgetUsd: 5, client: scripted, paths, known: findings });
  return pair(bugs, [...findings, ...explored.findings]);
}

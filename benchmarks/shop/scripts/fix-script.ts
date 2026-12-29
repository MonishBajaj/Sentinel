import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Turn } from "@sentinel/explorer/testing";
import { benchmarkDir, type Bug } from "./shops.ts";

/**
 * Proposes the reference fix, without using a real model.
 *
 * This checks that every fix can be expressed as edits, that the checks let good fixes
 * through, and that the scorer works. It says nothing about how well a real model does.
 */
export async function fixScript({ patch, file }: Bug): Promise<Turn[]> {
  const text = await readFile(path.join(benchmarkDir, patch), "utf8");
  // One edit per hunk: the lines before and after the change.
  const edits = text
    .split(/^@@.*@@.*\n/m)
    .slice(1)
    .map((hunk) => {
      const lines = hunk.replace(/\n$/, "").split("\n");
      const side = (sign: string) =>
        lines
          .filter((line) => line.startsWith(sign) || line.startsWith(" ") || line === "")
          .map((line) => line.slice(1))
          .join("\n");
      return { file, find: side("-"), replace: side("+") };
    });
  return [() => [["propose_fix", { summary: "Scripted", explanation: "", edits }]]];
}

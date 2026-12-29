import { defineTools } from "@sentinel/agent";
import { z } from "zod";

export const { tools, parseCall } = defineTools({
  read_file: {
    description: "Shows a source file with line numbers.",
    input: z.object({
      file: z.string().describe("Path exactly as listed"),
      from_line: z.number().int().describe("1 to start at the top"),
    }),
  },
  search_code: {
    description: "Finds lines that contain some text, ignoring case, in every source file.",
    input: z.object({ text: z.string() }),
  },
  propose_fix: {
    description:
      "Tries a fix on a new copy of the app. The app is built, the failing test has to pass in " +
      "three of three runs, the app's own tests have to keep passing, and a crawl may not find " +
      "new problems. If the fix passes, the work is done. If not, you get the reason. Every call " +
      "starts from the original code, so include all edits each time.",
    input: z.object({
      summary: z
        .string()
        .describe("What the fix changes, in one short sentence, like a commit title"),
      explanation: z
        .string()
        .describe("Why this fixes the cause, and any side effects a reviewer should know about"),
      edits: z.array(
        z.object({
          file: z.string(),
          find: z.string().describe("Code to replace, copied exactly. It must be in the file once"),
          replace: z.string(),
        }),
      ),
    }),
  },
});

export type ToolCall = Exclude<ReturnType<typeof parseCall>, string>;

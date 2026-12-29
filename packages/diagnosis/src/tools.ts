import { defineTools } from "@sentinel/agent";
import { z } from "zod";

const ROLES = [
  "alert",
  "button",
  "checkbox",
  "combobox",
  "dialog",
  "heading",
  "img",
  "link",
  "option",
  "radio",
  "spinbutton",
  "status",
  "tab",
  "textbox",
] as const;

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
  try_test: {
    description:
      "Writes a browser test and runs it three times on the app as it is now. The test repeats " +
      "the steps of the problem and then makes your checks, which describe the CORRECT behaviour. " +
      "So it should fail now, and pass once the problem is fixed. You get the failure message. " +
      "For a problem with an error, a check that the error is gone is added for you.",
    input: z.object({
      name: z
        .string()
        .describe("The correct behaviour, such as: an empty cart shows a total of $0"),
      shows: z
        .array(z.string())
        .describe(
          "Text that is on the page when it works, in page order. It must match the visible text",
        ),
      hides: z.array(z.string()).describe("Text that isn't on the page when it works. Often empty"),
      controls: z
        .array(
          z.object({
            role: z.enum(ROLES),
            name: z.string().describe("The whole accessible name"),
            state: z.enum(["enabled", "disabled", "visible", "absent"]),
          }),
        )
        .describe("Controls and their state when it works. Often empty"),
      requests: z
        .array(
          z.object({
            method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
            path: z.string().describe("Such as /api/items, without a query"),
            times: z.number().int(),
          }),
        )
        .describe("How often a request is sent over all steps when it works. Often empty"),
    }),
  },
  submit_diagnosis: {
    description:
      "Hands in the diagnosis, together with the last test that failed as it should. Ends the work.",
    input: z.object({
      summary: z.string().describe("The root cause in one sentence"),
      explanation: z
        .string()
        .describe("How that code leads to what the user sees, in a few short sentences"),
      causes: z
        .array(
          z.object({
            file: z.string(),
            code: z.string().describe("The whole lines that are wrong, copied exactly"),
          }),
        )
        .describe("The code to change, most important first. Usually one entry of a few lines"),
    }),
  },
});

export type ToolCall = Exclude<ReturnType<typeof parseCall>, string>;

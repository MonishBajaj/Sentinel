import { defineTools } from "@sentinel/agent";
import { z } from "zod";

const ref = z.number().int().describe("The number in brackets before the item");

export const { tools, parseCall } = defineTools({
  open_page: {
    description: "Opens a page, like typing its address. Keeps cookies and saved data.",
    input: z.object({ path: z.string().describe("Path on this site, such as /about?tab=1") }),
  },
  click: {
    description: "Clicks a button, link, checkbox or radio button.",
    input: z.object({
      ref,
      double: z.boolean().describe("True to double-click, as an impatient user might"),
    }),
  },
  fill: {
    description: "Types into an input.",
    input: z.object({ ref, value: z.string().describe("Replaces what is in the field") }),
  },
  choose: {
    description: "Picks an option in a select.",
    input: z.object({ ref, option: z.string().describe("One of the listed options") }),
  },
  start_over: {
    description:
      "Opens the start page in a brand new browser with no saved data, and forgets all earlier steps.",
    input: z.object({}),
  },
  report_bug: {
    description:
      "Reports a problem that is visible on the current page. Every step since the last start_over " +
      "is replayed in new browsers, and the report is only accepted if the evidence appears again. " +
      "So call start_over first and repeat only the steps that matter. Evidence can use any text " +
      "shown to you, including Request lines and words like (disabled), but not reference numbers " +
      "or values that differ on every visit, such as order numbers.",
    input: z.object({
      title: z.string().describe("The problem in one short sentence"),
      expected: z.string().describe("What should have happened"),
      actual: z.string().describe("What happened instead"),
      basis: z.string().describe("Why your expectation is right, not just a preference"),
      quote: z
        .string()
        .describe(
          "Exact text from the site that makes the promise, or an empty string if none does",
        ),
      evidence: z
        .array(z.string())
        .describe("Exact text from the current page that shows the problem, in page order"),
      absent: z
        .array(z.string())
        .describe("Text that should be on the current page but isn't. Often empty"),
    }),
  },
});

export type ToolCall = Exclude<ReturnType<typeof parseCall>, string>;

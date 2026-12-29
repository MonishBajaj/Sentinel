import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

const ref = z.number().int().describe("The number in brackets before the item");

const inputs = {
  open_page: z.object({ path: z.string().describe("Path on this site, such as /about?tab=1") }),
  click: z.object({
    ref,
    double: z.boolean().describe("True to double-click, as an impatient user might"),
  }),
  fill: z.object({ ref, value: z.string().describe("Replaces what is in the field") }),
  choose: z.object({ ref, option: z.string().describe("One of the listed options") }),
  start_over: z.object({}),
  report_bug: z.object({
    title: z.string().describe("The problem in one short sentence"),
    expected: z.string().describe("What should have happened"),
    actual: z.string().describe("What happened instead"),
    basis: z.string().describe("Why your expectation is right, not just a preference"),
    quote: z
      .string()
      .describe("Exact text from the site that makes the promise, or an empty string if none does"),
    evidence: z
      .array(z.string())
      .describe("Exact text from the current page that shows the problem, in page order"),
    absent: z
      .array(z.string())
      .describe("Text that should be on the current page but isn't. Often empty"),
  }),
};

export type ToolName = keyof typeof inputs;
export type ToolCall = {
  [Name in ToolName]: { name: Name; input: z.infer<(typeof inputs)[Name]> };
}[ToolName];

const descriptions: Record<ToolName, string> = {
  open_page: "Opens a page, like typing its address. Keeps cookies and saved data.",
  click: "Clicks a button, link, checkbox or radio button.",
  fill: "Types into an input.",
  choose: "Picks an option in a select.",
  start_over:
    "Opens the start page in a brand new browser with no saved data, and forgets all earlier steps.",
  report_bug:
    "Reports a problem that is visible on the current page. Every step since the last start_over " +
    "is replayed in new browsers, and the report is only accepted if the evidence appears again. " +
    "So call start_over first and repeat only the steps that matter. Evidence can use any text " +
    "shown to you, including Request lines and words like (disabled), but not reference numbers " +
    "or values that differ on every visit, such as order numbers.",
};

export const tools: Anthropic.Beta.BetaTool[] = (Object.keys(inputs) as ToolName[]).map((name) => {
  const { $schema: _, ...schema } = z.toJSONSchema(inputs[name]);
  // JSON Schema's integer limits aren't supported in strict tools.
  const text = JSON.stringify(schema, (key, value) =>
    key === "minimum" || key === "maximum" ? undefined : value,
  );
  return {
    name,
    description: descriptions[name],
    strict: true,
    input_schema: JSON.parse(text),
  };
});

/** Checks a tool call from the model. Returns a message for the model if it's unusable. */
export function parseCall(name: string, input: unknown): ToolCall | string {
  if (!Object.hasOwn(inputs, name)) return `There is no tool called ${name}.`;
  const parsed = inputs[name as ToolName].safeParse(input);
  if (!parsed.success) return `Invalid input: ${z.prettifyError(parsed.error)}`;
  return { name, input: parsed.data } as ToolCall;
}

import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

type Definitions = Record<string, { description: string; input: z.ZodObject }>;

/** Turns tool definitions into what the API needs, plus a check for the calls that come back. */
export function defineTools<const T extends Definitions>(definitions: T) {
  type Call = {
    [Name in keyof T & string]: { name: Name; input: z.infer<T[Name]["input"]> };
  }[keyof T & string];

  const tools = Object.entries(definitions).map(
    ([name, { description, input }]): Anthropic.Beta.BetaTool => {
      const { $schema: _, ...schema } = z.toJSONSchema(input);
      // JSON Schema's integer limits aren't supported in strict tools.
      const text = JSON.stringify(schema, (key, value) =>
        key === "minimum" || key === "maximum" ? undefined : value,
      );
      return { name, description, strict: true, input_schema: JSON.parse(text) };
    },
  );

  /** Returns a message for the model if the call is unusable. */
  function parseCall(name: string, input: unknown): Call | string {
    if (!Object.hasOwn(definitions, name)) return `There is no tool called ${name}.`;
    const parsed = definitions[name].input.safeParse(input);
    if (!parsed.success) return `Invalid input: ${z.prettifyError(parsed.error)}`;
    return { name, input: parsed.data } as Call;
  }

  return { tools, parseCall };
}

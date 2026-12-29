import Anthropic from "@anthropic-ai/sdk";
import type { Budget } from "./cost.ts";

const MAX_OUTPUT = 16_000;
/** With less room than this, an answer would probably be cut off and wasted. */
const MIN_OUTPUT = 3_000;
const WRAP_UP_AT = 0.75;
const MAX_SCHEMA_RETRIES = 2;

export type StopReason = "finished" | "budget" | "turn-limit" | "refused" | "error";
export type ToolUse = Anthropic.Beta.BetaToolUseBlock;

export interface AgentOptions {
  client: Anthropic;
  model: string;
  budget: Budget;
  system: string;
  tools: Anthropic.Beta.BetaTool[];
  /** The first message. */
  opening: string;
  /** Sent once, when most of the budget is used. */
  wrapUp: string;
  maxTurns: number;
  signal?: AbortSignal;
  /** Carries out one tool call. If it throws, the model sees the message. */
  runTool: (call: ToolUse) => Promise<string>;
  /** Runs before the calls of each turn. */
  onTurnStart?: () => void;
  onTurnEnd?: (turns: number) => void;
  /** Checked after each turn. True ends the conversation. */
  isDone?: () => boolean;
}

export interface AgentResult {
  turns: number;
  stopped: StopReason;
  error?: string;
  /** The model's closing words, if it had any. */
  text: string;
}

/** Turns an API failure into something the person running Sentinel can act on. */
function explain(error: InstanceType<typeof Anthropic.AnthropicError>): string {
  if (error instanceof Anthropic.CredentialsError) {
    return "No Claude API credentials found. Run `ant auth login` or set ANTHROPIC_API_KEY.";
  }
  if (error instanceof Anthropic.AuthenticationError) return "The Claude API key isn't valid.";
  if (error instanceof Anthropic.PermissionDeniedError) {
    return "This Claude API key isn't allowed to use this model.";
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "The Claude API rate limit was reached. Try again in a few minutes.";
  }
  if (error instanceof Anthropic.APIConnectionError) return "Couldn't reach the Claude API.";
  if (error instanceof Anthropic.NotFoundError) return "The Claude API doesn't know this model.";
  return `The Claude API returned an error: ${error.message}`;
}

/** Fails early, and free of charge, if the credentials or the model won't work. */
export async function checkAccess(model: string, client = new Anthropic()) {
  try {
    await client.models.retrieve(model);
  } catch (error) {
    throw error instanceof Anthropic.AnthropicError ? new Error(explain(error)) : error;
  }
}

/** Runs the calls of one turn in order. After a failure, the rest are skipped. */
async function runAll(calls: ToolUse[], { runTool, signal }: AgentOptions) {
  const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
  let failed = false;
  for (const call of calls) {
    let content = "Not done, because an earlier action in this turn failed.";
    let isError = failed;
    if (!failed) {
      try {
        content = await runTool(call);
      } catch (error) {
        signal?.throwIfAborted();
        isError = failed = true;
        content = error instanceof Error ? error.message : String(error);
      }
    }
    results.push({ type: "tool_result", tool_use_id: call.id, content, is_error: isError });
  }
  return results;
}

/**
 * Lets Claude work with tools until it's done or reaches a limit.
 *
 * Problems with the API end the conversation without throwing. Check `stopped`.
 */
export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const { client, model, budget, system, tools, opening, wrapUp, maxTurns, signal } = options;
  // Only ever appended to. Editing history would break caching and the model's reasoning.
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: opening }];
  let newChars = system.length + JSON.stringify(tools).length + opening.length;
  let schemaRetries = 0;
  let warned = false;
  let turns = 0;
  const end = (stopped: StopReason, more: { error?: string; text?: string } = {}) => ({
    turns,
    stopped,
    text: "",
    ...more,
  });

  try {
    while (turns < maxTurns) {
      const maxTokens = Math.min(MAX_OUTPUT, budget.affordableOutput(newChars));
      if (maxTokens < MIN_OUTPUT) return end("budget");
      const response = await client.beta.messages.create(
        {
          model,
          max_tokens: maxTokens,
          system,
          tools,
          messages,
          output_config: { effort: "medium" },
          cache_control: { type: "ephemeral" },
          // If a safety check declines a request, another model answers it instead.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal },
      );
      turns += 1;
      budget.record(response.model, response.usage);

      if (response.stop_reason === "end_turn") {
        const text = response.content.flatMap((block) => (block.type === "text" ? block.text : []));
        return end("finished", { text: text.join("\n") });
      }
      if (response.stop_reason === "refusal") return end("refused");
      // Nothing from this response may be used, but asking again can work.
      if (
        response.stop_reason === "schema_enforcement_failed" &&
        schemaRetries++ < MAX_SCHEMA_RETRIES
      ) {
        continue;
      }
      if (response.stop_reason !== "tool_use") {
        if (response.stop_reason === "max_tokens" && maxTokens < MAX_OUTPUT) return end("budget");
        return end("error", { error: `Claude stopped early (${response.stop_reason}).` });
      }
      schemaRetries = 0;

      options.onTurnStart?.();
      const calls = response.content.filter((block) => block.type === "tool_use");
      const content: Anthropic.Beta.BetaContentBlockParam[] = await runAll(calls, options);
      signal?.throwIfAborted();
      if (options.isDone?.()) return end("finished");
      if (!warned && budget.usedShare > WRAP_UP_AT) {
        warned = true;
        content.push({ type: "text", text: wrapUp });
      }
      messages.push({ role: "assistant", content: response.content }, { role: "user", content });
      newChars = JSON.stringify(content).length;
      options.onTurnEnd?.(turns);
    }
    return end("turn-limit");
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof Anthropic.AnthropicError)) throw error;
    return end("error", { error: explain(error) });
  }
}

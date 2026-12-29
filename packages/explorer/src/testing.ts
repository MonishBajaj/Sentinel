import { createServer } from "node:http";

/**
 * A stand-in for the Claude API that plays back a script, for testing everything around
 * the model without a key. It says nothing about how well a real model would do.
 */

export interface FakeRequest {
  max_tokens: number;
  messages: { role: string; content: string | Record<string, unknown>[] }[];
  [key: string]: unknown;
}

export type Call = [name: string, input: Record<string, unknown>];

/** Gets the newest page text, and returns tool calls, a final answer or a raw response. */
export type Turn = (page: string) => Call[] | string | Record<string, unknown>;

/** Finds the reference number of a line such as `button "Next"`. */
export function refOf(page: string, item: string): number {
  const line = page.split("\n").find((text) => text.replace(/^\[\d+\] /, "").startsWith(item));
  const match = line && /^\[(\d+)\]/.exec(line);
  if (!match) throw new Error(`No ${item} in:\n${page}`);
  return Number(match[1]);
}

const USAGE = {
  input_tokens: 100,
  output_tokens: 200,
  cache_creation_input_tokens: 1_000,
  cache_read_input_tokens: 5_000,
};

function newestText(request: FakeRequest): string {
  const content = request.messages.at(-1)!.content;
  if (typeof content === "string") return content;
  return String(content.findLast((block) => block.type === "tool_result")?.content ?? "");
}

/** Serves one conversation per script. After its script ends, a conversation finishes. */
export async function startFakeClaude(
  pickScript: (request: FakeRequest) => Turn[],
  { port = 0, usage = USAGE } = {},
) {
  const requests: FakeRequest[] = [];
  const server = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += chunk;
    if (incoming.method === "GET") {
      // The access check asks about the model.
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ type: "model", id: incoming.url?.split("/").at(-1) }));
      return;
    }
    try {
      const request: FakeRequest = JSON.parse(body);
      requests.push(request);
      const position = request.messages.filter((message) => message.role === "assistant").length;
      const turn = pickScript(request)[position] ?? (() => "Done.");
      const answer = turn(newestText(request));
      const message = {
        id: `msg_${requests.length}`,
        type: "message",
        role: "assistant",
        model: request.model,
        stop_sequence: null,
        usage,
        ...(typeof answer === "string"
          ? { stop_reason: "end_turn", content: [{ type: "text", text: answer }] }
          : Array.isArray(answer)
            ? {
                stop_reason: "tool_use",
                content: answer.map(([name, input], index) => ({
                  type: "tool_use",
                  id: `toolu_${requests.length}_${index}`,
                  name,
                  input,
                })),
              }
            : answer),
      };
      const status = "error" in message ? 400 : 200;
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(message));
    } catch (error) {
      // A mistake in a script should stop the test with its own message.
      response.writeHead(400, { "Content-Type": "application/json" });
      const text = error instanceof Error ? error.message : String(error);
      response.end(
        JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: text } }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

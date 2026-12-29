import { getRunSnapshot } from "@sentinel/db";
import { getDb, isId } from "@/lib/db";
import { isActive } from "@/lib/format";

export const dynamic = "force-dynamic";

const POLL_MS = 500;
const KEEP_ALIVE_MS = 15_000;

/**
 * Streams a run to the browser as Server-Sent Events: the whole snapshot each time
 * it changes, until the run is over. Sending all of it means a dropped connection
 * needs no catch-up logic.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isId(id) || !(await getRunSnapshot(getDb(), id))) {
    return new Response("Not found", { status: 404 });
  }

  const encoder = new TextEncoder();
  let stopped = false;
  const stream = new ReadableStream({
    async start(controller) {
      let previous = "";
      let lastSent = Date.now();
      const send = (text: string) => {
        controller.enqueue(encoder.encode(text));
        lastSent = Date.now();
      };
      try {
        while (!stopped && !request.signal.aborted) {
          const run = await getRunSnapshot(getDb(), id);
          if (!run || stopped) break;
          const data = JSON.stringify(run);
          if (data !== previous) send(`data: ${data}\n\n`);
          else if (Date.now() - lastSent > KEEP_ALIVE_MS) send(": still here\n\n");
          previous = data;
          if (!isActive(run.status)) break;
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
      } catch (error) {
        // The browser reconnects by itself when the stream ends early.
        if (!stopped) console.error(error);
      }
      if (!stopped) controller.close();
    },
    cancel() {
      stopped = true;
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
}

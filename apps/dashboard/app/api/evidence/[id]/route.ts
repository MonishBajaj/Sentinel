import { getEvidence } from "@sentinel/db";
import { getDb, isId } from "@/lib/db";

const TYPES = { screenshot: "image/png", "server-log": "text/plain; charset=utf-8" };

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const file = isId(id) ? await getEvidence(getDb(), id) : undefined;
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": TYPES[file.kind],
      "Cache-Control": "private, max-age=31536000, immutable",
      // The contents come from the app being tested, so never let them act as a page.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

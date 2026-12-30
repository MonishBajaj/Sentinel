import { finishRegistration } from "@sentinel/github";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { STATE_COOKIE } from "@/lib/github";

/** GitHub sends the user back here after they created the app. */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const jar = await cookies();
  const expected = jar.get(STATE_COOKIE)?.value;
  jar.delete({ name: STATE_COOKIE, path: "/github" });
  // Without this, another website could connect Sentinel to an app of its own.
  if (!code || !expected || state !== expected) redirect("/github?problem=state");

  const saved = await finishRegistration(code).then(
    () => true,
    (error: unknown) => {
      console.error(error);
      return false;
    },
  );
  redirect(saved ? "/github" : "/github?problem=code");
}

import { isLocalUrl } from "@sentinel/crawler/local-url";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Only answers to local host names. Otherwise any website could point its own domain at this
 * computer and use the dashboard, which can open pull requests, through the user's browser.
 */
export function proxy(request: NextRequest) {
  if (isLocalUrl(`http://${request.headers.get("host")}`)) return NextResponse.next();
  return new NextResponse("The dashboard is only available on this computer.", { status: 403 });
}

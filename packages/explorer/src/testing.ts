export * from "@sentinel/agent/testing";

/** Finds the reference number of a line such as `button "Next"`. */
export function refOf(page: string, item: string): number {
  const line = page.split("\n").find((text) => text.replace(/^\[\d+\] /, "").startsWith(item));
  const match = line && /^\[(\d+)\]/.exec(line);
  if (!match) throw new Error(`No ${item} in:\n${page}`);
  return Number(match[1]);
}

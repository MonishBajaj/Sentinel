const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The crawler submits forms, so it must never be pointed at someone else's site. */
export function isLocalUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return (
    parsed !== null &&
    ["http:", "https:"].includes(parsed.protocol) &&
    LOCAL_HOSTS.includes(parsed.hostname)
  );
}

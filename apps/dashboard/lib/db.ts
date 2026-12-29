import { connect, type Database } from "@sentinel/db";

// Kept on globalThis so hot reloads don't open a new connection pool every time.
const store = globalThis as typeof globalThis & { sentinelDb?: Database };

export function getDb(): Database {
  return (store.sentinelDb ??= connect());
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Postgres rejects malformed ids with an error, so check before asking. */
export function isId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

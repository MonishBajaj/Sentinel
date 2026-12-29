import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export const DEFAULT_DATABASE_URL = "postgres://sentinel:sentinel@127.0.0.1:5433/sentinel";

export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
}

export function connect(url = databaseUrl()) {
  const client = postgres(url, { max: 10 });
  return Object.assign(drizzle(client, { schema }), { close: () => client.end({ timeout: 5 }) });
}

export type Database = ReturnType<typeof connect>;

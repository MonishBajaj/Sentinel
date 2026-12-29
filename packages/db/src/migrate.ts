import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { connect } from "./client.ts";

/** Creates the database if it's missing, then applies any new migrations. */
export async function migrateDatabase(url: string) {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.href, { max: 1 });
  try {
    const existing = await admin`select 1 from pg_database where datname = ${name}`;
    if (existing.length === 0) await admin`create database ${admin(name)}`;
  } finally {
    await admin.end();
  }

  const db = connect(url);
  try {
    await migrate(db, { migrationsFolder: path.join(import.meta.dirname, "../migrations") });
  } finally {
    await db.close();
  }
}

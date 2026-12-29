import { connect, databaseUrl } from "./client.ts";
import { migrateDatabase } from "./migrate.ts";
import { projects } from "./schema.ts";

try {
  await migrateDatabase(databaseUrl());
  const db = connect();
  if ((await db.$count(projects)) === 0) {
    await db.insert(projects).values({ name: "Sample shop", appPath: "apps/shop" });
  }
  await db.close();
  console.log("Database is ready.");
} catch (error) {
  console.error("Couldn't set up the database. Is Docker running, and did you run pnpm db:up?");
  console.error(error instanceof Error ? error.message || error : error);
  process.exitCode = 1;
}

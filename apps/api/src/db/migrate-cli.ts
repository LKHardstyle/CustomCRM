import { loadEnv } from "../config/env.ts";
import { createDb } from "./database.ts";
import { MIGRATIONS_DIR, migrate } from "./migrate.ts";

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
try {
  const { applied } = await migrate(db, MIGRATIONS_DIR);
  process.stdout.write(
    applied.length === 0 ? "Database is up to date.\n" : `Applied: ${applied.join(", ")}\n`,
  );
} finally {
  await db.destroy();
}

import type { OneTimePeriod, Stage } from "@customcrm/shared";
import { sql } from "kysely";
import type { Db } from "../db/database.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

// ---------- Stages ----------

/** Every Stage, in the pipeline's order. */
export async function listStages(db: Db): Promise<Stage[]> {
  return db
    .selectFrom("stages")
    .select(["id", "name", "position", "version"])
    .orderBy("position")
    .execute();
}

// ---------- The one-time period ----------

export async function getOneTimePeriod(db: Db): Promise<OneTimePeriod> {
  const { months } = await db
    .selectFrom("settings")
    .select("one_time_period_months as months")
    .executeTakeFirstOrThrow();
  return { months };
}

export async function setOneTimePeriod(db: Db, { months }: OneTimePeriod): Promise<OneTimePeriod> {
  await db
    .updateTable("settings")
    .set({ one_time_period_months: months, updated_at: sql`now()` })
    .execute();
  return { months };
}

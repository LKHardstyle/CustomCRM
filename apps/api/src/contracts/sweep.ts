import { sql } from "kysely";
import { counts, ran, recomputeRelationships } from "../contacts/relationships.ts";
import type { Db } from "../db/database.ts";
import { serverToday } from "../today.ts";

/**
 * The expiry sweep (#90): the CRM's first background job. Relationships are stored, and a
 * Contract can start or stop running with nobody changing anything: a one-time Contract runs out
 * after `runsUntil`, a Contract entered for a later day starts on it, and a Contract ended for a
 * later day ends on it. The sweep recomputes the Relationships of every Company with a Contract
 * that has started and counts (not archived on its own), authored by the CRM, with as cause the Contract whose start, end or period
 * passed most recently. A recompute writes only what differs, so running it again writes nothing,
 * and a recompute made in the meantime for any other reason has already caught the Company up.
 *
 * Each Company is recomputed in its own transaction, holding its row `for update` as every
 * recompute does. One that fails doesn't stop the others; the failures are thrown together at the
 * end.
 *
 * @param now The server's clock, whose today decides what is running.
 * @returns How many Companies' Relationships changed.
 */
export async function endDueContracts(db: Db, now: Date): Promise<number> {
  const today = serverToday(now);
  // Per Company, the started Contract whose last change of running is latest: its start date,
  // the day after `runsUntil`, or its end date, whichever have come. One archived on its own or one
  // that never ran counts for nothing, so it is neither a reason to recompute nor a cause.
  const due = await db
    .selectFrom("contracts")
    .select(["company_id", "id"])
    .distinctOn("company_id")
    .where("starts_on", "<=", today)
    .where(counts)
    .where(ran)
    .orderBy("company_id")
    .orderBy(
      sql`greatest(
        starts_on,
        case when runs_until < ${today}::date then runs_until + 1 end,
        case when ends_on <= ${today}::date then ends_on end
      )`,
      "desc",
    )
    .orderBy("id")
    .execute();

  let changed = 0;
  const failures: unknown[] = [];
  for (const { company_id: companyId, id } of due) {
    try {
      const changes = await db.transaction().execute(async (trx) => {
        // Archived Companies too: a Relationship says nothing about whether it is archived.
        await trx
          .selectFrom("companies")
          .select("id")
          .where("id", "=", companyId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        return recomputeRelationships(trx, companyId, { kind: "contract", id }, null, today);
      });
      if (changes.length > 0) changed += 1;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `The expiry sweep failed for ${String(failures.length)} Companies`,
    );
  }
  return changed;
}

const HOUR = 60 * 60 * 1000;

/**
 * Runs the sweep now and then hourly, as the server does from startup, until the returned
 * function stops it. A run that fails is logged and the next one runs as planned; a run still
 * going when the next is due is not started twice. One API instance is enough: several would each
 * sweep, which is harmless since a sweep writes only what differs (#81, Further Notes).
 */
export function scheduleSweep(
  sweep: () => Promise<unknown>,
  log: { error: (details: { err: unknown }, message: string) => void },
): () => void {
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await sweep();
    } catch (error) {
      log.error({ err: error }, "The expiry sweep failed");
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), HOUR);
  return () => {
    clearInterval(timer);
  };
}

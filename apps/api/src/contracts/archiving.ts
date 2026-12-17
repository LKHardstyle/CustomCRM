import type { ArchiveData } from "@customcrm/shared";
import { sql, type Transaction, type UpdateObject } from "kysely";
import type { Actor } from "../auth/actor.ts";
import { requireAdminPowers } from "../contacts/owners.ts";
import { lockCompany, recomputeRelationships } from "../contacts/relationships.ts";
import type { Database } from "../db/database.ts";
import {
  recordCascade,
  recordChange,
  type CompanyCascade,
  type HistoryRecord,
} from "../history/history.ts";
import { companyArchived, notArchived, notFound, staleVersion } from "../http/errors.ts";

/*
 * Archiving and restoring Deals and Contracts, which works the same for both: on its own by an
 * Admin or an Owner of its Company, when it stops (or starts again) counting for the Relationships,
 * or along with its Company, when it counts as before.
 */

/** Which records: Deals or Contracts. */
export type ArchivedRecord = "deal" | "contract";

const TABLES = { deal: "deals", contract: "contracts" } as const;
const NAMES = { deal: "Deal", contract: "Contract" } as const;

const historyRecord = (record: ArchivedRecord, id: string): HistoryRecord =>
  record === "deal" ? { dealId: id } : { contractId: id };

/** What archiving sets: archived on its own, or along with its Company. */
function archived(
  how: "on its own" | "along with its Company",
): UpdateObject<Database, "deals" | "contracts"> {
  return {
    archived_at: sql`now()`,
    archived_along_with_company: how === "along with its Company",
    version: sql`version + 1`,
    updated_at: sql`now()`,
  };
}

/** What restoring sets. */
const RESTORED: UpdateObject<Database, "deals" | "contracts"> = {
  archived_at: null,
  archived_along_with_company: null,
  version: sql`version + 1`,
  updated_at: sql`now()`,
};

/**
 * Archives an active Deal or Contract on its own: 404 if there is no such active one, 403 unless
 * the actor is an Admin or an Owner of its Company, 409 if it is no longer at the version the client
 * loaded. It stops counting for the Relationships, which are recomputed with it as their cause.
 */
export async function archiveOnItsOwn(
  trx: Transaction<Database>,
  record: ArchivedRecord,
  id: string,
  { version, note }: ArchiveData,
  actor: Actor,
  today: string,
): Promise<void> {
  const table = TABLES[record];
  const company = await lockCompany(trx, { of: table, id });
  const current = await trx
    .selectFrom(table)
    .select("version")
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  // No such one, an archived one, or one of an archived Company (archived along with it).
  if (company?.archived_at !== null || current === undefined) {
    throw notFound(`The ${NAMES[record]}`);
  }
  await requireAdminPowers(trx, [company.id], actor);
  if (current.version !== version) throw staleVersion();

  await trx.updateTable(table).set(archived("on its own")).where("id", "=", id).execute();
  await recordChange(trx, {
    record: historyRecord(record, id),
    kind: "archived",
    userId: actor.id,
    changes: [],
    note,
  });
  await recomputeRelationships(trx, company.id, { kind: record, id }, actor.id, today);
}

/**
 * Restores an archived Deal or Contract: 404 if there is no such archived one, 403 unless the
 * actor is an Admin or an Owner of its Company, 409 (`company-archived`) while its Company is
 * archived, whatever the version, and 409 if it is no longer at the version the client loaded. It
 * counts for the Relationships again, which are recomputed with it as their cause.
 */
export async function restoreOnItsOwn(
  trx: Transaction<Database>,
  record: ArchivedRecord,
  id: string,
  { version, note }: ArchiveData,
  actor: Actor,
  today: string,
): Promise<void> {
  const table = TABLES[record];
  const company = await lockCompany(trx, { of: table, id });
  const current = await trx
    .selectFrom(table)
    .select("version")
    .where("id", "=", id)
    .where("archived_at", "is not", null)
    .forUpdate()
    .executeTakeFirst();
  if (company === undefined || current === undefined) {
    throw notArchived(`The archived ${NAMES[record]}`);
  }
  await requireAdminPowers(trx, [company.id], actor);
  // Reloading wouldn't help while its Company is archived, so that is said first.
  if (company.archived_at !== null) throw companyArchived(company.name, NAMES[record]);
  if (current.version !== version) throw staleVersion();

  await trx.updateTable(table).set(RESTORED).where("id", "=", id).execute();
  await recordChange(trx, {
    record: historyRecord(record, id),
    kind: "restored",
    userId: actor.id,
    changes: [],
    note,
  });
  await recomputeRelationships(trx, company.id, { kind: record, id }, actor.id, today);
}

/**
 * Archives the active Deals or Contracts of a Company being archived, each with an entry in its own
 * History that points to the Company's. They still count for the Relationships, which don't
 * change. The caller has locked the Company.
 */
export async function archiveRecordsAlongWithCompany(
  cascade: CompanyCascade,
  record: ArchivedRecord,
): Promise<void> {
  const archivedIds = await cascade.trx
    .updateTable(TABLES[record])
    .set(archived("along with its Company"))
    .where("company_id", "=", cascade.companyId)
    .where("archived_at", "is", null)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "archived",
    archivedIds.map(({ id }) => historyRecord(record, id)),
  );
}

/**
 * Restores the Deals or Contracts archived along with a Company being restored, each with an entry
 * in its own History that points to the Company's. Those archived on their own stay archived. The
 * caller has locked the Company.
 */
export async function restoreRecordsAlongWithCompany(
  cascade: CompanyCascade,
  record: ArchivedRecord,
): Promise<void> {
  const restoredIds = await cascade.trx
    .updateTable(TABLES[record])
    .set(RESTORED)
    .where("company_id", "=", cascade.companyId)
    .where("archived_along_with_company", "=", true)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "restored",
    restoredIds.map(({ id }) => historyRecord(record, id)),
  );
}

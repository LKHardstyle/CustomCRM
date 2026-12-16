import {
  RELATIONSHIPS,
  RELATIONSHIPS_HISTORY_FIELD,
  type HistoryChange,
  type Relationship,
} from "@customcrm/shared";
import type { Transaction } from "kysely";
import type { Database, Db } from "../db/database.ts";

/**
 * Relationships of Companies (see GLOSSARY.md, Relationship): what each Company is to the Team.
 * Any User sets them by hand. The shared schema has already refused forbidden combinations.
 */

/** The Relationships of each of these Companies, in the app's fixed order. None is an empty list. */
export async function relationshipsOf(
  db: Db | Transaction<Database>,
  companyIds: readonly string[],
): Promise<Map<string, Relationship[]>> {
  const found = new Map<string, Set<Relationship>>(companyIds.map((id) => [id, new Set()]));
  if (companyIds.length > 0) {
    const rows = await db
      .selectFrom("company_relationships")
      .select(["company_id", "relationship"])
      .where("company_id", "in", companyIds)
      .execute();
    for (const row of rows) found.get(row.company_id)?.add(row.relationship);
  }
  return new Map(
    [...found].map(([id, values]) => [id, RELATIONSHIPS.filter((value) => values.has(value))]),
  );
}

/** These Companies' rows, each with its Relationships (`relationshipsOf`), in one query. */
export async function withRelationships<Row extends { id: string }>(
  db: Db | Transaction<Database>,
  rows: readonly Row[],
): Promise<(Row & { relationships: Relationship[] })[]> {
  const relationships = await relationshipsOf(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({ ...row, relationships: relationships.get(row.id) ?? [] }));
}

/**
 * Gives the Company exactly these Relationships, if that changes them, and returns the History
 * changes: each one removed, then each one added, in the app's fixed order. Call inside the
 * transaction that has locked the Company row.
 */
export async function changeRelationships(
  trx: Transaction<Database>,
  companyId: string,
  wanted: readonly Relationship[],
): Promise<HistoryChange[]> {
  const current = (await relationshipsOf(trx, [companyId])).get(companyId) ?? [];
  const removed = current.filter((value) => !wanted.includes(value));
  const added = RELATIONSHIPS.filter((value) => wanted.includes(value) && !current.includes(value));
  if (removed.length > 0) {
    await trx
      .deleteFrom("company_relationships")
      .where("company_id", "=", companyId)
      .where("relationship", "in", removed)
      .execute();
  }
  if (added.length > 0) {
    await trx
      .insertInto("company_relationships")
      .values(added.map((relationship) => ({ company_id: companyId, relationship })))
      .execute();
  }
  return [
    ...removed.map((value) => ({ field: RELATIONSHIPS_HISTORY_FIELD, old: value, new: null })),
    ...added.map((value) => ({ field: RELATIONSHIPS_HISTORY_FIELD, old: null, new: value })),
  ];
}

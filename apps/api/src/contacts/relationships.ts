import {
  RELATIONSHIPS,
  RELATIONSHIPS_HISTORY_FIELD,
  type HistoryChange,
  type Relationship,
} from "@customcrm/shared";
import type { Transaction } from "kysely";
import type { Database, Db } from "../db/database.ts";
import { recordChange } from "../history/history.ts";

/**
 * Relationships of Companies (see GLOSSARY.md, Relationship): what each Company is to the Team.
 * They follow from the Company's Deals and Contracts (ADR 0007) through `recomputeRelationships`.
 * Until a Company has a Deal or Contract in a group, any User still sets that group by hand; the
 * shared schema has already refused forbidden combinations.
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

/**
 * These Companies' rows, each with its Relationships (`relationshipsOf`) and those of them set by
 * hand, in one query.
 */
export async function withRelationships<Row extends { id: string }>(
  db: Db | Transaction<Database>,
  rows: readonly Row[],
): Promise<(Row & { relationships: Relationship[]; relationshipsSetByHand: Relationship[] })[]> {
  const ids = rows.map((row) => row.id);
  const found =
    ids.length === 0
      ? []
      : await db
          .selectFrom("company_relationships")
          .select(["company_id", "relationship", "set_by_hand"])
          .where("company_id", "in", ids)
          .execute();
  const inOrder = (id: string, byHandOnly: boolean): Relationship[] =>
    RELATIONSHIPS.filter((value) =>
      found.some(
        (row) =>
          row.company_id === id && row.relationship === value && (!byHandOnly || row.set_by_hand),
      ),
    );
  return rows.map((row) => ({
    ...row,
    relationships: inOrder(row.id, false),
    relationshipsSetByHand: inOrder(row.id, true),
  }));
}

/**
 * Gives the Company exactly these Relationships by hand, if that changes them, and returns the
 * History changes: each one removed, then each one added, in the app's fixed order. Call inside
 * the transaction that has locked the Company row.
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

/** The Relationships of each group, which the rules decide together. */
const GROUPS = {
  sales: ["prospect", "customer", "former-customer"],
  supplier: ["supplier", "former-supplier"],
  partner: ["partner"],
} as const satisfies Record<string, readonly Relationship[]>;

/**
 * Works out the Company's Relationships from its Deals (and, once they exist, its Contracts),
 * writes the difference, and records it in the Company's History with its cause and author. A
 * group in which the Company has no Deal or Contract keeps what was set by hand; once it has one,
 * the rules decide the group and replace anything set by hand in it. Returns the changes, which
 * are empty if nothing changed (and then nothing is recorded).
 *
 * Call inside the transaction that makes the change, holding the Company row `for update`, so
 * that two recomputes for one Company run one after the other.
 *
 * @param cause The Deal whose change is the reason to recompute.
 * @param userId The User who made that change.
 */
export async function recomputeRelationships(
  trx: Transaction<Database>,
  companyId: string,
  cause: { kind: "deal"; id: string },
  userId: string,
): Promise<HistoryChange[]> {
  const deals = await trx
    .selectFrom("deals")
    .select((eb) => [
      eb.fn.countAll<string>().as("all"),
      eb.fn.countAll<string>().filterWhere("state", "=", "open").as("open"),
    ])
    .where("company_id", "=", companyId)
    .executeTakeFirstOrThrow();

  // Group by group: undefined leaves the group as it is. No Contracts exist yet, so a Company
  // with a Deal has never had a sales Contract, and is a Prospect while one is open.
  const decided: Partial<Record<keyof typeof GROUPS, readonly Relationship[]>> =
    Number(deals.all) > 0 ? { sales: Number(deals.open) > 0 ? ["prospect"] : [] } : {};

  const current = await trx
    .selectFrom("company_relationships")
    .select(["relationship", "set_by_hand"])
    .where("company_id", "=", companyId)
    .execute();
  const removed: Relationship[] = [];
  const added: Relationship[] = [];
  const nowFollowing: Relationship[] = [];
  for (const [group, wanted] of Object.entries(decided)) {
    const members: readonly Relationship[] = GROUPS[group as keyof typeof GROUPS];
    for (const row of current) {
      if (!members.includes(row.relationship)) continue;
      if (!wanted.includes(row.relationship)) removed.push(row.relationship);
      else if (row.set_by_hand) nowFollowing.push(row.relationship);
    }
    for (const value of wanted) {
      if (!current.some((row) => row.relationship === value)) added.push(value);
    }
  }

  if (removed.length > 0) {
    await trx
      .deleteFrom("company_relationships")
      .where("company_id", "=", companyId)
      .where("relationship", "in", removed)
      .execute();
  }
  // A value set by hand that the rules now give too follows from records from now on. Its value
  // doesn't change, so History lists nothing.
  if (nowFollowing.length > 0) {
    await trx
      .updateTable("company_relationships")
      .set({ set_by_hand: false })
      .where("company_id", "=", companyId)
      .where("relationship", "in", nowFollowing)
      .execute();
  }
  if (added.length > 0) {
    await trx
      .insertInto("company_relationships")
      .values(
        added.map((relationship) => ({ company_id: companyId, relationship, set_by_hand: false })),
      )
      .execute();
  }

  const inOrder = (values: readonly Relationship[]) =>
    RELATIONSHIPS.filter((value) => values.includes(value));
  const changes: HistoryChange[] = [
    ...inOrder(removed).map((value) => ({
      field: RELATIONSHIPS_HISTORY_FIELD,
      old: value,
      new: null,
    })),
    ...inOrder(added).map((value) => ({
      field: RELATIONSHIPS_HISTORY_FIELD,
      old: null,
      new: value,
    })),
  ];
  if (changes.length > 0) {
    await recordChange(trx, {
      record: { companyId },
      kind: "edited",
      userId,
      changes,
      cause,
    });
  }
  return changes;
}

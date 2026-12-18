import {
  RELATIONSHIPS,
  RELATIONSHIPS_HISTORY_FIELD,
  RELATIONSHIPS_SET_BY_HAND_HISTORY_FIELD,
  type HistoryCause,
  type HistoryChange,
  type Relationship,
} from "@customcrm/shared";
import type { ExpressionBuilder, ExpressionWrapper, SqlBool, Transaction } from "kysely";
import type { Database, Db } from "../db/database.ts";
import { recordChange } from "../history/history.ts";

/**
 * Relationships of Companies (see GLOSSARY.md, Relationship): what each Company is to the Team.
 * They follow from the Company's Deals and Contracts (ADR 0007) through `recomputeRelationships`;
 * no User sets them. Values set by hand before then stay until a Deal or Contract decides their
 * group.
 */

/**
 * These Companies' rows, each with its Relationships in the app's fixed order (none is an empty
 * list) and those of them set by hand, in one query.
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
 * Locks a Company `for update`, by its id or as the Company of a Deal or Contract, as every
 * recompute of its Relationships needs: two recomputes for one Company then run one after the
 * other. Undefined if there is no such Company (or record), or with `which: "active"`, if it is
 * archived.
 */
export function lockCompany(
  trx: Transaction<Database>,
  company: string | { of: "deals" | "contracts"; id: string },
  which: "active" | "active or archived" = "active or archived",
): Promise<{ id: string; name: string; archived_at: Date | null } | undefined> {
  let query = trx
    .selectFrom("companies")
    .select(["id", "name", "archived_at"])
    .where("id", "=", (eb) =>
      typeof company === "string"
        ? eb.val(company)
        : eb.selectFrom(company.of).select("company_id").where("id", "=", company.id),
    );
  if (which === "active") query = query.where("archived_at", "is", null);
  return query.forUpdate().executeTakeFirst();
}

/**
 * Whether a Deal or Contract counts for the Relationships: unless it is archived on its own. One
 * archived along with its Company counts as it did before (`archived_along_with_company` is null
 * while it is active, true along with its Company, false on its own).
 */
export function counts(
  eb: ExpressionBuilder<Database, "deals" | "contracts">,
): ExpressionWrapper<Database, "deals" | "contracts", SqlBool> {
  return eb.or([eb("archived_at", "is", null), eb("archived_along_with_company", "=", true)]);
}

/**
 * Whether a Contract ran at all: unless it ended on its start date. A Contract doesn't run on its
 * end date, so one ended on its start date (an ongoing Contract emptied before it started, or a
 * partnership Contract ended on its first day) never ran, and counts for nothing.
 */
export function ran(
  eb: ExpressionBuilder<Database, "contracts">,
): ExpressionWrapper<Database, "contracts", SqlBool> {
  return eb.or([eb("ends_on", "is", null), eb("ends_on", ">", eb.ref("starts_on"))]);
}

/** The Relationships of each group, which the rules decide together. */
const GROUPS = {
  sales: ["prospect", "customer", "former-customer"],
  supplier: ["supplier", "former-supplier"],
  partner: ["partner"],
} as const satisfies Record<string, readonly Relationship[]>;

/**
 * Works out the Company's Relationships from its Deals and Contracts, writes the difference, and
 * records it in the Company's History with its cause and author. A group in which the Company has
 * no Deal or Contract that counts keeps what was set by hand, and loses any value that followed
 * from them; once it has one, the rules decide the group and replace anything set by hand in it.
 * A value set by hand that the rules give too stays and stops being set by hand, which the CRM
 * records in an entry of its own (`author: null`) with the same cause. Returns the changes of both
 * entries, which are empty if nothing changed (and then nothing is recorded).
 *
 * The sales group: a Customer while a sales Contract is running, a Former customer once one has
 * started and none is running, otherwise a Prospect while a Deal is open. The supplier group: a
 * Supplier while a supplier Contract is running, a Former supplier once one has started and none
 * is running. The partner group: a Partner while a partnership Contract is running, and nothing
 * otherwise once one has started; there is no Former partner. A Contract whose start date hasn't
 * come yet counts for nothing until that day, and one that never ran (`ran`) counts for nothing.
 *
 * Only Deals and Contracts that aren't archived on their own count. One archived along with its
 * Company counts as it did before, so archiving or restoring a Company changes nothing.
 *
 * Call inside the transaction that makes the change, holding the Company row `for update`, so
 * that two recomputes for one Company run one after the other.
 *
 * @param cause The Deal or Contract whose change is the reason to recompute.
 * @param userId The User who made that change, or null for the CRM itself: the expiry sweep, when
 *   only time has passed.
 * @param today The server's today (`YYYY-MM-DD`), which decides what is running.
 */
export async function recomputeRelationships(
  trx: Transaction<Database>,
  companyId: string,
  cause: HistoryCause,
  userId: string | null,
  today: string,
): Promise<HistoryChange[]> {
  const deals = await trx
    .selectFrom("deals")
    .select((eb) => [
      eb.fn.countAll<string>().as("all"),
      eb.fn.countAll<string>().filterWhere("state", "=", "open").as("open"),
    ])
    .where("company_id", "=", companyId)
    .where(counts)
    .executeTakeFirstOrThrow();
  const contracts = await trx
    .selectFrom("contracts")
    .select((eb) => [
      "kind",
      eb.fn.countAll<string>().as("started"),
      eb.fn
        .countAll<string>()
        .filterWhere((w) =>
          w.and([
            w.or([w("ends_on", "is", null), w("ends_on", ">", today)]),
            w.or([w("runs_until", "is", null), w("runs_until", ">=", today)]),
          ]),
        )
        .as("running"),
    ])
    .where("company_id", "=", companyId)
    .where("kind", "in", ["sales", "supplier", "partnership"])
    .where(counts)
    .where(ran)
    .where("starts_on", "<=", today)
    .groupBy("kind")
    .execute();
  const count = (kind: "sales" | "supplier" | "partnership") => {
    const row = contracts.find((found) => found.kind === kind);
    return { started: Number(row?.started ?? 0), running: Number(row?.running ?? 0) };
  };
  const sales = count("sales");
  const supplier = count("supplier");
  const partnerships = count("partnership");

  const current = await trx
    .selectFrom("company_relationships")
    .select(["relationship", "set_by_hand"])
    .where("company_id", "=", companyId)
    .execute();

  // Group by group: undefined leaves only what was set by hand in the group.
  const decided: Partial<Record<keyof typeof GROUPS, readonly Relationship[]>> = {};
  if (sales.running > 0) decided.sales = ["customer"];
  else if (sales.started > 0) decided.sales = ["former-customer"];
  else if (Number(deals.all) > 0) decided.sales = Number(deals.open) > 0 ? ["prospect"] : [];
  if (supplier.running > 0) decided.supplier = ["supplier"];
  else if (supplier.started > 0) decided.supplier = ["former-supplier"];
  // There is no Former partner. A Partner that follows from records stops being one once no
  // partnership Contract that counts runs, also when the only one's start date has moved past
  // today or it has been archived on its own (an undefined group loses what followed).
  if (partnerships.running > 0) decided.partner = ["partner"];
  else if (partnerships.started > 0) decided.partner = [];
  const removed: Relationship[] = [];
  const added: Relationship[] = [];
  const nowFollowing: Relationship[] = [];
  for (const group of Object.keys(GROUPS) as (keyof typeof GROUPS)[]) {
    const members: readonly Relationship[] = GROUPS[group];
    const wanted = decided[group];
    if (wanted === undefined) {
      // No Deal or Contract counts in it (any there was has been archived on its own): what
      // followed from them goes, what was set by hand stays.
      for (const row of current) {
        if (members.includes(row.relationship) && !row.set_by_hand) removed.push(row.relationship);
      }
      continue;
    }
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
  // doesn't change; the CRM records that it stops being set by hand (below).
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
  // No User chose that a value stops being set by hand, so the CRM is its author, in an entry of
  // its own beside any change the User made.
  const confirmed: HistoryChange[] = inOrder(nowFollowing).map((value) => ({
    field: RELATIONSHIPS_SET_BY_HAND_HISTORY_FIELD,
    old: value,
    new: null,
  }));
  if (confirmed.length > 0) {
    await recordChange(trx, {
      record: { companyId },
      kind: "edited",
      userId: null,
      changes: confirmed,
      cause,
    });
  }
  return [...changes, ...confirmed];
}

import type {
  HistoryCause,
  HistoryChange,
  HistoryEntry,
  HistoryKind,
  HistoryPage,
  HistoryQueryData,
} from "@customcrm/shared";
import { sql, type Transaction } from "kysely";
import type { Database, Db } from "../db/database.ts";

/**
 * History (ADR 0005): entries are only ever inserted, in the same transaction as the change they
 * record, so a change whose entry can't be written fails too. The database refuses to update or
 * delete them.
 */

/** The record a History entry belongs to. */
export type HistoryRecord =
  | { companyId: string }
  | { contactPersonId: string }
  | { interactionId: string }
  | { followUpId: string }
  | { dealId: string }
  | { contractId: string }
  | { supplyId: string };

/** The record's id in each of the History table's record columns: one set, the others null. */
function recordColumns(record: HistoryRecord): {
  company_id: string | null;
  contact_person_id: string | null;
  interaction_id: string | null;
  follow_up_id: string | null;
  deal_id: string | null;
  contract_id: string | null;
  supply_id: string | null;
} {
  return {
    company_id: "companyId" in record ? record.companyId : null,
    contact_person_id: "contactPersonId" in record ? record.contactPersonId : null,
    interaction_id: "interactionId" in record ? record.interactionId : null,
    follow_up_id: "followUpId" in record ? record.followUpId : null,
    deal_id: "dealId" in record ? record.dealId : null,
    contract_id: "contractId" in record ? record.contractId : null,
    supply_id: "supplyId" in record ? record.supplyId : null,
  };
}

/** The migration that started each record's History; when it ran is when that History starts. */
function historyMigration(record: HistoryRecord): string {
  if ("interactionId" in record) return "0008_interaction_history.sql";
  if ("followUpId" in record) return "0013_follow_ups.sql";
  if ("dealId" in record) return "0015_deals.sql";
  if ("contractId" in record) return "0016_contracts.sql";
  if ("supplyId" in record) return "0023_supply_tidying.sql";
  return "0004_history.sql";
}

/**
 * The fields that changed between two versions of a record, in the order given. `before` is null
 * for a record that is being created, so every field it was created with is listed.
 */
export function changedFields<K extends string>(
  fields: readonly K[],
  before: Readonly<Record<K, string | null>> | null,
  after: Readonly<Record<K, string | null>>,
): HistoryChange[] {
  const changes: HistoryChange[] = [];
  for (const field of fields) {
    const old = before === null ? null : before[field];
    const value = after[field];
    if (old !== value) changes.push({ field, old, new: value });
  }
  return changes;
}

/** Writes one entry; returns its id. Call inside the transaction that makes the change. */
export async function recordChange(
  trx: Transaction<Database>,
  entry: {
    record: HistoryRecord;
    kind: HistoryKind;
    /** The User who made the change, or null for the CRM itself (the expiry sweep, and a Relationship set by hand that the rules confirm). */
    userId: string | null;
    changes: HistoryChange[];
    cascadedFrom?: string;
    /** An Admin's note on an archive or restore. A cascaded entry shows its parent's instead. */
    note?: string | null | undefined;
    /** On a Company's entry: the Deal or Contract whose change changed its Relationships. */
    cause?: HistoryCause | undefined;
  },
): Promise<string> {
  const row = await trx
    .insertInto("history_entries")
    .values({
      ...recordColumns(entry.record),
      kind: entry.kind,
      user_id: entry.userId,
      changes: JSON.stringify(entry.changes),
      cascaded_from: entry.cascadedFrom ?? null,
      note: entry.note ?? null,
      cause_deal_id: entry.cause?.kind === "deal" ? entry.cause.id : null,
      cause_contract_id: entry.cause?.kind === "contract" ? entry.cause.id : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * A Company's archive or restore, as the records that go along with it see it: made in its
 * transaction, by its author, with its History entry (`entryId`) to point to.
 */
export interface CompanyCascade {
  trx: Transaction<Database>;
  companyId: string;
  entryId: string;
  userId: string;
}

/**
 * Writes an entry for each record archived or restored along with a Company, pointing to the
 * Company's entry, which carries the Note.
 */
export async function recordCascade(
  { trx, entryId, userId }: CompanyCascade,
  kind: "archived" | "restored",
  records: readonly HistoryRecord[],
): Promise<void> {
  for (const record of records) {
    await recordChange(trx, { record, kind, userId, changes: [], cascadedFrom: entryId });
  }
}

/** A record's History, newest first. The caller has already checked the record may be read. */
export async function readHistory(
  db: Db,
  record: HistoryRecord,
  query: HistoryQueryData,
): Promise<HistoryPage> {
  const migration = historyMigration(record);
  const base = db.selectFrom("history_entries as h").where((eb) => {
    if ("companyId" in record) return eb("h.company_id", "=", record.companyId);
    if ("contactPersonId" in record) {
      return eb("h.contact_person_id", "=", record.contactPersonId);
    }
    if ("interactionId" in record) return eb("h.interaction_id", "=", record.interactionId);
    if ("followUpId" in record) return eb("h.follow_up_id", "=", record.followUpId);
    if ("dealId" in record) return eb("h.deal_id", "=", record.dealId);
    if ("supplyId" in record) return eb("h.supply_id", "=", record.supplyId);
    return eb("h.contract_id", "=", record.contractId);
  });

  const [rows, count, started] = await Promise.all([
    base
      // The CRM itself writes entries with no User.
      .leftJoin("users as u", "u.id", "h.user_id")
      .leftJoin("history_entries as parent", "parent.id", "h.cascaded_from")
      .select([
        "h.id",
        "h.kind",
        "h.at",
        "h.changes",
        "h.cascaded_from",
        "h.cause_deal_id",
        "h.cause_contract_id",
        "parent.company_id as parent_company_id",
        // A cascaded entry shows the note of the Company's entry it was made along with.
        sql<string | null>`coalesce(h.note, parent.note)`.as("note"),
        "u.id as author_id",
        "u.display_name as author_name",
        "u.deactivated_at as author_deactivated_at",
      ])
      .orderBy("h.at", "desc")
      .orderBy("h.seq", "desc")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    base.select(sql<number>`count(*)::int`.as("total")).executeTakeFirstOrThrow(),
    sql<{ applied_at: Date }>`
      select applied_at from schema_migrations where name = ${migration}
    `.execute(db),
  ]);

  const startedAt = started.rows[0]?.applied_at;
  if (startedAt === undefined) throw new Error(`${migration} has not been applied`);

  // Contact persons archived or restored along with a Company, listed on the Company's entries.
  const archiveIds = rows
    .filter((row) => row.kind === "archived" || row.kind === "restored")
    .map((row) => row.id);
  const alongWith =
    "companyId" in record && archiveIds.length > 0
      ? await db
          .selectFrom("history_entries as h")
          .innerJoin("contact_persons as cp", "cp.id", "h.contact_person_id")
          .select(["h.cascaded_from", "cp.id", "cp.first_name", "cp.last_name"])
          .where("h.cascaded_from", "in", archiveIds)
          .orderBy(sql`lower(cp.last_name)`)
          .orderBy(sql`lower(cp.first_name)`)
          .orderBy("cp.id")
          .execute()
      : [];

  const items: HistoryEntry[] = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    at: row.at.toISOString(),
    author:
      row.author_id === null || row.author_name === null
        ? null
        : {
            id: row.author_id,
            displayName: row.author_name,
            deactivated: row.author_deactivated_at !== null,
          },
    changes: row.changes,
    note: row.note,
    alongWithCompany:
      row.cascaded_from === null || row.parent_company_id === null
        ? null
        : { companyId: row.parent_company_id, entryId: row.cascaded_from },
    contactPersons: alongWith
      .filter((cp) => cp.cascaded_from === row.id)
      .map((cp) => ({ id: cp.id, firstName: cp.first_name, lastName: cp.last_name })),
    cause:
      row.cause_deal_id !== null
        ? { kind: "deal", id: row.cause_deal_id }
        : row.cause_contract_id !== null
          ? { kind: "contract", id: row.cause_contract_id }
          : null,
  }));

  return {
    startsAt: startedAt.toISOString(),
    items,
    total: count.total,
    companyNames: await companyNames(db, mentionedCompanies(items)),
    causes: await causes(db, items),
  };
}

/**
 * What names each Deal and Contract these entries give as their cause, archived or not, and
 * whether it is archived.
 */
async function causes(db: Db, items: HistoryEntry[]): Promise<HistoryPage["causes"]> {
  const ids = (kind: "deal" | "contract"): string[] => [
    ...new Set(items.flatMap((item) => (item.cause?.kind === kind ? [item.cause.id] : []))),
  ];
  const dealIds = ids("deal");
  const contractIds = ids("contract");
  const [deals, contracts] = await Promise.all([
    dealIds.length === 0
      ? []
      : db
          .selectFrom("deals")
          .select(["id", "title", "archived_at"])
          .where("id", "in", dealIds)
          .execute(),
    contractIds.length === 0
      ? []
      : db
          .selectFrom("contracts")
          .select([
            "id",
            "kind",
            "archived_at",
            sql<string>`to_char(starts_on, 'YYYY-MM-DD')`.as("start_date"),
          ])
          .where("id", "in", contractIds)
          .execute(),
  ]);
  return {
    deals: Object.fromEntries(
      deals.map((deal) => [deal.id, { title: deal.title, archived: deal.archived_at !== null }]),
    ),
    contracts: Object.fromEntries(
      contracts.map((contract) => [
        contract.id,
        {
          kind: contract.kind,
          startDate: contract.start_date,
          archived: contract.archived_at !== null,
        },
      ]),
    ),
  };
}

function mentionedCompanies(items: HistoryEntry[]): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.alongWithCompany !== null) ids.add(item.alongWithCompany.companyId);
    for (const change of item.changes) {
      if (change.field !== "companyId") continue;
      if (change.old !== null) ids.add(change.old);
      if (change.new !== null) ids.add(change.new);
    }
  }
  return [...ids];
}

/** Current names of these Companies, archived or not. */
async function companyNames(db: Db, ids: string[]): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  const rows = await db
    .selectFrom("companies")
    .select(["id", "name"])
    .where("id", "in", ids)
    .execute();
  return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

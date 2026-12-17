import type {
  ArchivedContract,
  ArchivedContractPage,
  ArchivedContractQueryData,
  Contract,
  ContractArchiveData,
  ContractCreateData,
  ContractTerm,
  Discount,
  ContractPage,
  ContractQueryData,
  ContractUpdateData,
  HistoryChange,
  HistoryPage,
  HistoryQueryData,
} from "@customcrm/shared";
import { sql, type Transaction, type UpdateObject } from "kysely";
import type { Actor } from "../auth/actor.ts";
import {
  discountColumns,
  discountOf,
  discountText,
  lineChanges,
  priceLines,
  sameDiscount,
  sameLines,
  withTotals,
  type PricedLine,
} from "../catalogue/product-lines.ts";
import { hasAdminPowers, readerHasAdminPowersAt, requireAdminPowers } from "../contacts/owners.ts";
import { recomputeRelationships } from "../contacts/relationships.ts";
import type { Database, Db } from "../db/database.ts";
import {
  changedFields,
  readHistory,
  recordCascade,
  recordChange,
  type CompanyCascade,
} from "../history/history.ts";
import {
  companyArchived,
  contractEnded,
  invalidRequest,
  notArchived,
  notFound,
  staleVersion,
  type FieldErrors,
} from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

/**
 * Enters a sales Contract by hand at an active Company: 404 if there is no such active Company,
 * 403 unless the actor is one of its current Owners or an Admin (ADR 0006), and 400 naming every
 * Product that is not active. Each line takes its Product's price now; a one-time Contract runs
 * until the day before its start date plus the one-time period at this moment. The Company's
 * Relationships are recomputed, with the Contract as their cause.
 *
 * @param today The server's today, which decides whether it is running.
 */
export async function enterContract(
  db: Db,
  companyId: string,
  input: ContractCreateData,
  actor: Actor,
  currency: string,
  today: string,
): Promise<Contract> {
  return db.transaction().execute(async (trx) => {
    // `for update`, as every recompute of the Company's Relationships locks it.
    const company = await trx
      .selectFrom("companies")
      .select("id")
      .where("id", "=", companyId)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The company");
    await requireAdminPowers(trx, [company.id], actor);

    const errors: FieldErrors[number][] = [];
    const lines = await priceLines(trx, input.lines, new Map(), errors);
    if (errors.length > 0) throw invalidRequest(400, errors);

    const contract = await createSalesContract(trx, {
      companyId: company.id,
      term: input.term,
      startDate: input.startDate,
      lines,
      discount: input.discount ?? null,
      dealId: null,
      createdBy: actor.id,
      currency,
      today,
    });
    const cause = { kind: "contract", id: contract.id } as const;
    await recomputeRelationships(trx, company.id, cause, actor.id, today);
    return contract;
  });
}

/**
 * Creates a sales Contract at a Company whose row the caller has locked, with these lines at the
 * prices given, and records it in its History as `created` by `createdBy`. A one-time Contract runs
 * until the day before its start date plus the one-time period at this moment. The caller has
 * checked who may, and recomputes the Company's Relationships with the cause it knows.
 *
 * @param dealId The Deal it is won from, or null for one entered by hand.
 * @param today The server's today, which decides whether it is running.
 */
export async function createSalesContract(
  trx: Transaction<Database>,
  input: {
    companyId: string;
    term: ContractTerm;
    startDate: string;
    lines: readonly PricedLine[];
    discount: Discount | null;
    dealId: string | null;
    createdBy: string;
    currency: string;
    today: string;
  },
): Promise<Contract> {
  const { id } = await trx
    .insertInto("contracts")
    .values({
      company_id: input.companyId,
      kind: "sales",
      term: input.term,
      starts_on: input.startDate,
      runs_until: input.term === "one-time" ? await runsUntil(trx, input.startDate) : null,
      ...discountColumns(input.discount),
      deal_id: input.dealId,
      created_by: input.createdBy,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await replaceLines(trx, id, input.lines);

  const contract = await findContract(trx, id, input.currency, input.today);
  if (contract === undefined) throw new Error("The new Contract could not be read back");
  await recordChange(trx, {
    record: { contractId: id },
    kind: "created",
    userId: input.createdBy,
    changes: contractChanges(null, contract),
  });
  return contract;
}

/**
 * The last day a one-time Contract starting on this day runs: the day before its start date plus
 * the one-time period as it is now (31 August plus 6 months is 28 February, so it runs until the
 * 27th). Postgres does the calendar arithmetic, keeping a month's last day within the month.
 */
async function runsUntil(trx: Transaction<Database>, startDate: string): Promise<string> {
  const { day } = await trx
    .selectFrom("settings")
    .select(
      sql<string>`to_char((${startDate}::date + make_interval(months => one_time_period_months))::date - 1, 'YYYY-MM-DD')`.as(
        "day",
      ),
    )
    .forShare()
    .executeTakeFirstOrThrow();
  return day;
}

/**
 * One Contract: 404 if there is no such one, or it is archived and the reader is neither an Admin
 * nor an Owner of its Company.
 */
export async function getContract(
  db: Db,
  id: string,
  reader: Actor,
  currency: string,
  today: string,
): Promise<Contract> {
  const contract = await findReadable(db, id, reader, currency, today);
  if (contract === undefined) throw notFound("The Contract");
  return contract;
}

/** One Contract, active or, for an Admin or an Owner of its Company, archived. */
async function findReadable(
  db: Db,
  id: string,
  reader: Actor,
  currency: string,
  today: string,
): Promise<Contract | undefined> {
  const row = await contractRows(db, "any").where("k.id", "=", id).executeTakeFirst();
  if (row === undefined) return undefined;
  if (row.archived_at !== null && !(await hasAdminPowers(db, row.company_id, reader))) {
    return undefined;
  }
  const [contract] = await withDetails(db, [row], currency, today);
  return contract;
}

/**
 * Edits a Contract's start date, lines and Discount: 404 if there is no such Contract at an active
 * Company, 403 unless the actor is one of its Company's current Owners or an Admin, 409 if it is no
 * longer at the version the client loaded or has ended, and 400 as entering answers, except that
 * Products already on it may stay though retired. A Product that stays keeps its line's price; one
 * added takes its current price. No lines ends an ongoing Contract today (or on its start date, if
 * that is later); a one-time Contract keeps at least one (400). A new start date of a one-time
 * Contract recomputes `runsUntil` with the one-time period as it is now. An edit that changes
 * nothing writes nothing; any other recomputes the Company's Relationships.
 */
export async function updateContract(
  db: Db,
  id: string,
  input: ContractUpdateData,
  actor: Actor,
  currency: string,
  today: string,
): Promise<Contract> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    // The Company first, as entering locks it. A Contract's Company never changes.
    const company = await trx
      .selectFrom("companies")
      .select("id")
      .where("id", "=", (eb) =>
        eb.selectFrom("contracts").select("company_id").where("id", "=", id),
      )
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The Contract");
    const current = await trx
      .selectFrom("contracts")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    const before = await findContract(trx, id, currency, today);
    if (current === undefined || before === undefined) throw notFound("The Contract");
    await requireAdminPowers(trx, [company.id], actor);
    if (current.version !== version) throw staleVersion();
    if (before.endDate !== null) throw contractEnded(before.endDate);

    const errors: FieldErrors[number][] = [];
    let lines: PricedLine[] | undefined;
    if (fields.lines !== undefined) {
      const kept = new Map(before.lines.map((line) => [line.product.id, line.price]));
      lines = await priceLines(trx, fields.lines, kept, errors);
      if (fields.lines.length === 0 && before.term === "one-time") {
        errors.push({
          path: "/lines",
          message: "A one-time Contract keeps at least one line; it ends only by its period.",
        });
      }
    }
    if (errors.length > 0) throw invalidRequest(400, errors);

    const changes =
      (fields.startDate !== undefined && fields.startDate !== before.startDate) ||
      (fields.lines !== undefined && !sameLines(fields.lines, before.lines)) ||
      (fields.discount !== undefined && !sameDiscount(fields.discount, before.discount));
    if (!changes) return before;

    const startDate = fields.startDate ?? before.startDate;
    const ends = lines?.length === 0;
    await trx
      .updateTable("contracts")
      .set({
        starts_on: startDate,
        ...(before.term === "one-time" && startDate !== before.startDate
          ? { runs_until: await runsUntil(trx, startDate) }
          : {}),
        ...(ends ? { ends_on: today > startDate ? today : startDate } : {}),
        ...(fields.discount === undefined ? {} : discountColumns(fields.discount)),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
    if (lines !== undefined) await replaceLines(trx, id, lines);

    const after = await findContract(trx, id, currency, today);
    if (after === undefined) throw new Error("The edited Contract could not be read back");
    await recordChange(trx, {
      record: { contractId: id },
      kind: "edited",
      userId: actor.id,
      changes: contractChanges(before, after),
    });
    await recomputeRelationships(trx, company.id, { kind: "contract", id }, actor.id, today);
    return after;
  });
}

/** Gives the Contract exactly these Product lines, in this order. */
async function replaceLines(
  trx: Transaction<Database>,
  contractId: string,
  lines: readonly PricedLine[],
): Promise<void> {
  await trx.deleteFrom("contract_lines").where("contract_id", "=", contractId).execute();
  if (lines.length === 0) return;
  await trx
    .insertInto("contract_lines")
    .values(
      lines.map((line, index) => ({
        contract_id: contractId,
        product_id: line.productId,
        position: index + 1,
        quantity: String(line.quantity),
        price: line.price,
      })),
    )
    .execute();
}

/** The fields of a Contract that History lists by value, named as the API names them. */
const CONTRACT_FIELDS = ["kind", "term", "startDate", "runsUntil", "endDate", "discount"] as const;

/**
 * What changed between two versions of a Contract, for its History; `before` is null for one being
 * entered. The Discount is written as `discountText` writes it, and each line removed, added or
 * given another quantity is a change of its own (`lines`).
 */
function contractChanges(before: Contract | null, after: Contract): HistoryChange[] {
  const values = (contract: Contract) => ({
    kind: contract.kind,
    term: contract.term,
    startDate: contract.startDate,
    runsUntil: contract.runsUntil,
    endDate: contract.endDate,
    discount: discountText(contract.discount),
  });
  return [
    ...changedFields(CONTRACT_FIELDS, before === null ? null : values(before), values(after)),
    ...lineChanges(before?.lines ?? [], after.lines),
  ];
}

/**
 * A Contract's History, newest first: 404 if there is no such Contract. Every User reads an active
 * one's; an archived one's only an Admin or an Owner of its Company.
 */
export async function contractHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  reader: Actor,
  currency: string,
  today: string,
): Promise<HistoryPage> {
  if ((await findReadable(db, id, reader, currency, today)) === undefined) {
    throw notFound("The Contract");
  }
  return readHistory(db, { contractId: id }, query);
}

// ---------- Archiving ----------

/**
 * Archives an active Contract of any kind on its own: 404 if there is no such active Contract, 403
 * unless the actor is an Admin or an Owner of its Company, 409 if it is no longer at the version
 * the client loaded. It stops counting for the Relationships, which are recomputed with it as
 * their cause.
 */
export async function archiveContract(
  db: Db,
  id: string,
  { version, note }: ContractArchiveData,
  actor: Actor,
  today: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const contract = await trx
      .selectFrom("contracts")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    // No such Contract, an archived one, or one of an archived Company (archived along with it).
    if (company?.archived_at !== null || contract === undefined) throw notFound("The Contract");
    await requireAdminPowers(trx, [company.id], actor);
    if (contract.version !== version) throw staleVersion();

    await trx.updateTable("contracts").set(archived("on its own")).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { contractId: id },
      kind: "archived",
      userId: actor.id,
      changes: [],
      note,
    });
    await recomputeRelationships(trx, company.id, { kind: "contract", id }, actor.id, today);
  });
}

/**
 * Restores an archived Contract: 404 if there is no such archived Contract, 403 unless the actor is
 * an Admin or an Owner of its Company, 409 (`company-archived`) while its Company is archived,
 * whatever the version, and 409 if it is no longer at the version the client loaded. It counts for
 * the Relationships again, which are recomputed with it as their cause.
 */
export async function restoreContract(
  db: Db,
  id: string,
  { version, note }: ContractArchiveData,
  actor: Actor,
  currency: string,
  today: string,
): Promise<Contract> {
  return db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const contract = await trx
      .selectFrom("contracts")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is not", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined || contract === undefined) {
      throw notArchived("The archived Contract");
    }
    await requireAdminPowers(trx, [company.id], actor);
    // Reloading wouldn't help while its Company is archived, so that is said first.
    if (company.archived_at !== null) throw companyArchived(company.name, "Contract");
    if (contract.version !== version) throw staleVersion();

    await trx.updateTable("contracts").set(RESTORED).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { contractId: id },
      kind: "restored",
      userId: actor.id,
      changes: [],
      note,
    });
    await recomputeRelationships(trx, company.id, { kind: "contract", id }, actor.id, today);
    const restored = await findContract(trx, id, currency, today);
    if (restored === undefined) throw new Error("The restored Contract could not be read back");
    return restored;
  });
}

/**
 * Locks the Company of a Contract, active or archived, `for update`, as every recompute of its
 * Relationships locks it; undefined if there is no such Contract.
 */
function lockCompanyOf(trx: Transaction<Database>, contractId: string) {
  return trx
    .selectFrom("companies")
    .select(["id", "name", "archived_at"])
    .where("id", "=", (eb) =>
      eb.selectFrom("contracts").select("company_id").where("id", "=", contractId),
    )
    .forUpdate()
    .executeTakeFirst();
}

/** What archiving sets on a Contract: archived on its own, or along with its Company. */
function archived(
  how: "on its own" | "along with its Company",
): UpdateObject<Database, "contracts"> {
  return {
    archived_at: sql`now()`,
    archived_along_with_company: how === "along with its Company",
    version: sql`version + 1`,
    updated_at: sql`now()`,
  };
}

/** What restoring sets on a Contract. */
const RESTORED: UpdateObject<Database, "contracts"> = {
  archived_at: null,
  archived_along_with_company: null,
  version: sql`version + 1`,
  updated_at: sql`now()`,
};

/**
 * Archives the active Contracts of every kind of a Company being archived, running or ended, each
 * with an entry in its own History that points to the Company's. They still count for the
 * Relationships, which don't change. The caller has locked the Company.
 */
export async function archiveContractsAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const archivedIds = await cascade.trx
    .updateTable("contracts")
    .set(archived("along with its Company"))
    .where("company_id", "=", cascade.companyId)
    .where("archived_at", "is", null)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "archived",
    archivedIds.map(({ id }) => ({ contractId: id })),
  );
}

/**
 * Restores the Contracts archived along with a Company being restored, each with an entry in its
 * own History that points to the Company's. Those archived on their own stay archived. The caller
 * has locked the Company.
 */
export async function restoreContractsAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const restoredIds = await cascade.trx
    .updateTable("contracts")
    .set(RESTORED)
    .where("company_id", "=", cascade.companyId)
    .where("archived_along_with_company", "=", true)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "restored",
    restoredIds.map(({ id }) => ({ contractId: id })),
  );
}

// ---------- Lists ----------

/** A Company's Contracts, newest start date first: 404 if there is no such active Company. */
export async function companyContracts(
  db: Db,
  companyId: string,
  query: ContractQueryData,
  currency: string,
  today: string,
): Promise<ContractPage> {
  const company = await db
    .selectFrom("companies")
    .select("id")
    .where("id", "=", companyId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (company === undefined) throw notFound("The company");
  const rows = contractRows(db).where("k.company_id", "=", companyId);
  const [items, count] = await Promise.all([
    rows
      .orderBy("k.starts_on", "desc")
      .orderBy("k.created_at", "desc")
      .orderBy("k.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: await withDetails(db, items, currency, today), total: count.total };
}

/**
 * The archived Contracts, most recently archived first, with whether each was archived along with
 * its Company and whether that Company is archived. For the Archived view: those of the Companies
 * the reader has an Admin's powers at.
 */
export async function listArchivedContracts(
  db: Db,
  query: ArchivedContractQueryData,
  reader: Actor,
  currency: string,
  today: string,
): Promise<ArchivedContractPage> {
  const rows = contractRows(db, "archived").where((eb) =>
    readerHasAdminPowersAt(db, reader, eb.ref("k.company_id")),
  );
  const [page, count] = await Promise.all([
    rows
      .orderBy("k.archived_at", "desc")
      .orderBy("k.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  const contracts = await withDetails(db, page, currency, today);
  return {
    items: page.map((row, index): ArchivedContract => {
      const contract = contracts[index];
      if (contract === undefined || row.archived_at === null) {
        throw new Error("Expected an archived Contract");
      }
      return {
        ...contract,
        company: { ...contract.company, archived: row.company_archived_at !== null },
        archivedAt: row.archived_at.toISOString(),
        archivedAlongWithCompany: row.archived_along_with_company === true,
      };
    }),
    total: count.total,
  };
}

// ---------- Reading ----------

/** Which Contracts to read: active ones at active Companies, archived ones, or any. */
type Visible = "active" | "archived" | "any";

/**
 * Sales Contracts, active ones at active Companies unless `visible` says otherwise, with their
 * Company and who entered them.
 */
function contractRows(db: Db | Transaction<Database>, visible: Visible = "active") {
  const rows = db
    .selectFrom("contracts as k")
    .innerJoin("companies as c", "c.id", "k.company_id")
    .innerJoin("users as creator", "creator.id", "k.created_by")
    .leftJoin("deals as won", "won.id", "k.deal_id")
    .select([
      "k.id",
      "k.company_id",
      "c.name as company_name",
      "k.term",
      // Calendar days as text, so that no time zone can shift them to another day.
      sql<string>`to_char(k.starts_on, 'YYYY-MM-DD')`.as("start_date"),
      sql<string | null>`to_char(k.ends_on, 'YYYY-MM-DD')`.as("end_date"),
      sql<string | null>`to_char(k.runs_until, 'YYYY-MM-DD')`.as("runs_until"),
      "k.discount_percent",
      "k.discount_amount",
      "won.id as deal_id",
      "won.title as deal_title",
      "creator.id as creator_id",
      "creator.display_name as creator_name",
      "creator.deactivated_at as creator_deactivated_at",
      "k.created_at",
      "k.updated_at",
      "k.version",
      "k.archived_at",
      "k.archived_along_with_company",
      "c.archived_at as company_archived_at",
    ])
    .where("k.kind", "=", "sales");
  // Archiving a Company archives its Contracts, so an active one's Company is active too.
  if (visible === "active") {
    return rows.where("k.archived_at", "is", null).where("c.archived_at", "is", null);
  }
  if (visible === "archived") return rows.where("k.archived_at", "is not", null);
  return rows;
}

type ContractRow = Awaited<ReturnType<ReturnType<typeof contractRows>["execute"]>>[number];

/** One active Contract; undefined if there is none. */
async function findContract(
  db: Db | Transaction<Database>,
  id: string,
  currency: string,
  today: string,
): Promise<Contract | undefined> {
  const rows = await contractRows(db).where("k.id", "=", id).execute();
  const [contract] = await withDetails(db, rows, currency, today);
  return contract;
}

/**
 * Whether a Contract runs on `today`: from its start date, until the day before it ended, and a
 * one-time one until `runsUntil`.
 */
function runs(
  contract: Pick<Contract, "startDate" | "endDate" | "runsUntil">,
  today: string,
): boolean {
  return (
    contract.startDate <= today &&
    (contract.endDate === null || today < contract.endDate) &&
    (contract.runsUntil === null || today <= contract.runsUntil)
  );
}

/** The Contracts of these rows, in the same order, with their lines and totals. */
async function withDetails(
  db: Db | Transaction<Database>,
  rows: ContractRow[],
  currency: string,
  today: string,
): Promise<Contract[]> {
  if (rows.length === 0) return [];
  const lines = await db
    .selectFrom("contract_lines as l")
    .innerJoin("products as p", "p.id", "l.product_id")
    .select([
      "l.contract_id",
      "p.id",
      "p.name",
      "p.retired_at",
      // Without trailing zeros, as the client sent it: 2.5, not 2.500.
      sql<string>`trim_scale(l.quantity)::text`.as("quantity"),
      "l.price",
    ])
    .where(
      "l.contract_id",
      "in",
      rows.map((row) => row.id),
    )
    .orderBy("l.position")
    .execute();

  return rows.map((row): Contract => {
    if (row.term === null) throw new Error("A sales Contract has a term");
    const discount = discountOf(row);
    const priced = withTotals(
      lines.filter((line) => line.contract_id === row.id),
      discount,
    );
    const dates = { startDate: row.start_date, endDate: row.end_date, runsUntil: row.runs_until };
    return {
      id: row.id,
      company: { id: row.company_id, name: row.company_name },
      kind: "sales",
      term: row.term,
      ...dates,
      running: runs(dates, today),
      deal:
        row.deal_id === null || row.deal_title === null
          ? null
          : { id: row.deal_id, title: row.deal_title },
      lines: priced.lines,
      discount,
      currency,
      subtotal: priced.subtotal,
      discountAmount: priced.discountAmount,
      total: priced.total,
      createdBy: {
        id: row.creator_id,
        displayName: row.creator_name,
        deactivated: row.creator_deactivated_at !== null,
      },
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      version: row.version,
    };
  });
}

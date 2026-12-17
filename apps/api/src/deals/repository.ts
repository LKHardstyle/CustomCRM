import {
  hasAdminPowersEverywhere,
  type ArchivedDeal,
  type ArchivedDealPage,
  type ArchivedDealQueryData,
  type DealArchiveData,
  lineAmount,
  totals,
  type Deal,
  type DealCreateData,
  type DealPage,
  type DealPipeline,
  type DealPipelineQueryData,
  type DealQueryData,
  type DealUpdateData,
  type DealWinData,
  type HistoryChange,
  type HistoryPage,
  type HistoryQueryData,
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
import { userErrors } from "../contacts/people.ts";
import { createSalesContract } from "../contracts/repository.ts";
import { recomputeRelationships } from "../contacts/relationships.ts";
import type { Database, Db } from "../db/database.ts";
import { serverToday } from "../today.ts";
import {
  changedFields,
  readHistory,
  recordCascade,
  recordChange,
  type CompanyCascade,
} from "../history/history.ts";
import {
  cannotDecideDeal,
  companyArchived,
  dealDecided,
  invalidRequest,
  notArchived,
  notFound,
  staleVersion,
  type FieldErrors,
} from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

type FieldError = FieldErrors[number];
type Line = DealCreateData["lines"][number];

/**
 * Opens a Deal at an active Company: 404 if there is no such active Company, 400 naming every User
 * who is not active, every Product that is not active and a Stage that doesn't exist. Left out,
 * the Users are the opening User and the Stage is the first one. Each line takes its Product's
 * price now. The Company's Relationships are recomputed, with the Deal as their cause.
 *
 * The Company is locked `for update`, as every recompute of its Relationships locks it, and the
 * Users and Products are locked until it is opened, so none can be Deactivated or retired in
 * between.
 */
export async function openDeal(
  db: Db,
  companyId: string,
  input: DealCreateData,
  openedBy: string,
  currency: string,
  today: string,
): Promise<Deal> {
  return db.transaction().execute(async (trx) => {
    const company = await trx
      .selectFrom("companies")
      .select("id")
      .where("id", "=", companyId)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The company");

    const userIds = input.userIds ?? [openedBy];
    const stageId = input.stageId ?? (await firstStage(trx));
    const lines = await checkInput(trx, { userIds, stageId, lines: input.lines }, NOTHING_KEPT);
    if (lines === undefined) throw new Error("A Deal is opened with its lines");

    const { id } = await trx
      .insertInto("deals")
      .values({
        company_id: company.id,
        title: input.title,
        expected_close_on: input.expectedCloseDate,
        stage_id: stageId,
        ...discountColumns(input.discount ?? null),
        created_by: openedBy,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await replaceUsers(trx, id, userIds);
    await replaceLines(trx, id, lines);

    const deal = await findDeal(trx, id, currency);
    if (deal === undefined) throw new Error("The opened Deal could not be read back");
    await recordChange(trx, {
      record: { dealId: id },
      kind: "created",
      userId: openedBy,
      changes: dealChanges(null, deal),
    });
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, openedBy, today);
    return deal;
  });
}

/** The first Stage; there is always one. */
async function firstStage(trx: Transaction<Database>): Promise<string> {
  const stage = await trx
    .selectFrom("stages")
    .select("id")
    .orderBy("position")
    .limit(1)
    .executeTakeFirstOrThrow();
  return stage.id;
}

/**
 * One Deal: 404 if there is no such one, or it is archived and the reader is neither an Admin nor
 * an Owner of its Company.
 */
export async function getDeal(db: Db, id: string, reader: Actor, currency: string): Promise<Deal> {
  const deal = await findReadable(db, id, reader, currency);
  if (deal === undefined) throw notFound("The Deal");
  return deal;
}

/** One Deal, active or, for an Admin or an Owner of its Company, archived. */
async function findReadable(
  db: Db,
  id: string,
  reader: Actor,
  currency: string,
): Promise<Deal | undefined> {
  const row = await dealRows(db, "any").where("d.id", "=", id).executeTakeFirst();
  if (row === undefined) return undefined;
  if (row.archived_at !== null && !(await hasAdminPowers(db, row.company_id, reader))) {
    return undefined;
  }
  const [deal] = await withDetails(db, [row], currency);
  return deal;
}

/**
 * Edits an open Deal, everything but its Company, or moves it to another Stage: 404 if there is no
 * such Deal at an active Company, 409 (`deal-decided`) if it was won or lost, 409
 * (`stale-version`) if it is no longer at the version the client loaded, and
 * 400 as opening answers, except that Users and Products already on it may stay. A Product that
 * stays keeps the price its line has; one added takes its current price. An edit that changes
 * nothing writes nothing.
 */
export async function updateDeal(
  db: Db,
  id: string,
  input: DealUpdateData,
  editedBy: string,
  currency: string,
): Promise<Deal> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    // The Company first, as opening locks it. A Deal's Company never changes.
    const company = await trx
      .selectFrom("companies")
      .select("id")
      .where("id", "=", (eb) => eb.selectFrom("deals").select("company_id").where("id", "=", id))
      .where("archived_at", "is", null)
      .forShare()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The Deal");
    const current = await trx
      .selectFrom("deals")
      .select(["version", "state"])
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    const before = await findDeal(trx, id, currency);
    if (current === undefined || before === undefined) throw notFound("The Deal");
    if (current.state !== "open") throw dealDecided(current.state);
    if (current.version !== version) throw staleVersion();

    const kept: Kept = {
      userIds: new Set(before.users.map((user) => user.id)),
      prices: new Map(before.lines.map((line) => [line.product.id, line.price])),
    };
    const lines = await checkInput(
      trx,
      { userIds: fields.userIds, stageId: fields.stageId, lines: fields.lines },
      kept,
    );
    if (!changesAnything(before, fields)) return before;

    await trx
      .updateTable("deals")
      .set({
        ...(fields.title === undefined ? {} : { title: fields.title }),
        ...(fields.expectedCloseDate === undefined
          ? {}
          : { expected_close_on: fields.expectedCloseDate }),
        ...(fields.stageId === undefined ? {} : { stage_id: fields.stageId }),
        ...(fields.discount === undefined ? {} : discountColumns(fields.discount)),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
    if (fields.userIds !== undefined) await replaceUsers(trx, id, fields.userIds);
    if (lines !== undefined) await replaceLines(trx, id, lines);

    const after = await findDeal(trx, id, currency);
    if (after === undefined) throw new Error("The edited Deal could not be read back");
    await recordChange(trx, {
      record: { dealId: id },
      kind: "edited",
      userId: editedBy,
      changes: dealChanges(before, after),
    });
    return after;
  });
}

/**
 * Loses an open Deal: 404 if there is no such Deal at an active Company, 403 unless the actor is
 * an Admin or one of the Company's current Owners, 409 (`deal-decided`) if it was already won or
 * lost, and 409 (`stale-version`) if it is no longer at the version the client loaded. It leaves
 * its Stage, records who lost it and when, and the Company's Relationships are recomputed with the
 * Deal as their cause.
 */
export async function loseDeal(
  db: Db,
  id: string,
  version: number,
  actor: Actor,
  now: Date,
  currency: string,
): Promise<Deal> {
  return db.transaction().execute(async (trx) => {
    const { company, before } = await lockForDecision(trx, id, version, actor, currency);
    const after = await decide(trx, id, "lost", actor, now, currency);
    await recordChange(trx, {
      record: { dealId: id },
      kind: "edited",
      userId: actor.id,
      changes: [{ field: "state", old: "open", new: "lost" }, ...dealChanges(before, after)],
    });
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, actor.id, serverToday(now));
    return after;
  });
}

/**
 * Wins an open Deal as a whole: 404 if there is no such Deal at an active Company, 403 unless the
 * actor is an Admin or one of the Company's current Owners, 409 (`deal-decided`) if it was already
 * won or lost, 409 (`stale-version`) if it is no longer at the version the client loaded, and 400
 * if it has no lines. It leaves its Stage and records who won it and when; a sales Contract is
 * created with its lines, their prices and its Discount, linked to it, of the term asked for and
 * starting on the day asked for (today by default); and the Company's Relationships are
 * recomputed with the Deal as their cause.
 */
export async function winDeal(
  db: Db,
  id: string,
  input: DealWinData,
  actor: Actor,
  now: Date,
  currency: string,
): Promise<Deal> {
  const today = serverToday(now);
  return db.transaction().execute(async (trx) => {
    const { company, before } = await lockForDecision(trx, id, input.version, actor, currency);
    if (before.lines.length === 0) {
      throw invalidRequest(400, [
        { path: "/lines", message: "A Deal with no lines can't be won; add what was sold." },
      ]);
    }

    const after = await decide(trx, id, "won", actor, now, currency);
    await recordChange(trx, {
      record: { dealId: id },
      kind: "edited",
      userId: actor.id,
      changes: [{ field: "state", old: "open", new: "won" }, ...dealChanges(before, after)],
    });
    await createSalesContract(trx, {
      companyId: company.id,
      term: input.term,
      startDate: input.startDate ?? today,
      lines: before.lines.map((line) => ({
        productId: line.product.id,
        quantity: line.quantity,
        price: line.price,
      })),
      discount: before.discount,
      dealId: id,
      createdBy: actor.id,
      currency,
      today,
    });
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, actor.id, today);
    return after;
  });
}

/**
 * Locks a Deal's Company `for update`, as every recompute of its Relationships locks it, and then
 * the Deal, and checks that the actor may decide it and that it is open and at this version (404,
 * 403, 409 in that order). Returns the Company and the Deal as it is.
 */
async function lockForDecision(
  trx: Transaction<Database>,
  id: string,
  version: number,
  actor: Actor,
  currency: string,
): Promise<{ company: { id: string }; before: Deal }> {
  const company = await trx
    .selectFrom("companies")
    .select("id")
    .where("id", "=", (eb) => eb.selectFrom("deals").select("company_id").where("id", "=", id))
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (company === undefined) throw notFound("The Deal");
  const current = await trx
    .selectFrom("deals")
    .select(["version", "state"])
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  const before = await findDeal(trx, id, currency);
  if (current === undefined || before === undefined) throw notFound("The Deal");
  if (!(await mayDecide(trx, company.id, actor))) throw cannotDecideDeal();
  if (current.state !== "open") throw dealDecided(current.state);
  if (current.version !== version) throw staleVersion();
  return { company, before };
}

/** Marks an open Deal won or lost by the actor now, out of its Stage, and reads it back. */
async function decide(
  trx: Transaction<Database>,
  id: string,
  state: "won" | "lost",
  actor: Actor,
  now: Date,
  currency: string,
): Promise<Deal> {
  await trx
    .updateTable("deals")
    .set({
      state,
      stage_id: null,
      decided_by: actor.id,
      decided_at: now,
      version: sql`version + 1`,
      updated_at: sql`now()`,
    })
    .where("id", "=", id)
    .execute();
  const after = await findDeal(trx, id, currency);
  if (after === undefined) throw new Error(`The ${state} Deal could not be read back`);
  return after;
}

/**
 * Whether the actor may win or lose a Deal at this Company (ADR 0006): an Admin, or one of its
 * current Owners. The Owner row is locked, so nobody stops being an Owner until the change is made.
 */
async function mayDecide(
  trx: Transaction<Database>,
  companyId: string,
  actor: Actor,
): Promise<boolean> {
  if (hasAdminPowersEverywhere(actor.role)) return true;
  const owner = await trx
    .selectFrom("company_owners")
    .select("user_id")
    .where("company_id", "=", companyId)
    .where("user_id", "=", actor.id)
    .forShare()
    .executeTakeFirst();
  return owner !== undefined;
}

/** What is already on a Deal and may stay whatever became of it, with each line's price. */
interface Kept {
  userIds: ReadonlySet<string>;
  /** The price of each Product's line, by Product. */
  prices: ReadonlyMap<string, number>;
}

const NOTHING_KEPT: Kept = { userIds: new Set(), prices: new Map() };

/**
 * Checks what is given of a Deal being opened or edited, and answers 400 naming every problem at
 * its place. What is in `kept` is already on it and may stay. Locks the Users and Products it
 * checks. Returns the lines with the price each keeps: a Product already on the Deal keeps its
 * line's price, any other takes its current price.
 */
async function checkInput(
  trx: Transaction<Database>,
  input: {
    userIds?: readonly string[] | undefined;
    stageId?: string | undefined;
    lines?: readonly Line[] | undefined;
  },
  kept: Kept,
): Promise<PricedLine[] | undefined> {
  const errors: FieldError[] =
    input.userIds === undefined ? [] : await userErrors(trx, input.userIds, kept.userIds);

  if (input.stageId !== undefined) {
    const stage = await trx
      .selectFrom("stages")
      .select("id")
      .where("id", "=", input.stageId)
      .executeTakeFirst();
    if (stage === undefined) errors.push({ path: "/stageId", message: "There is no such Stage." });
  }

  const priced =
    input.lines === undefined ? undefined : await priceLines(trx, input.lines, kept.prices, errors);

  if (errors.length > 0) throw invalidRequest(400, errors);
  return priced;
}

/** Names exactly these Users on the Deal, keeping those who stay. */
async function replaceUsers(
  trx: Transaction<Database>,
  dealId: string,
  ids: readonly string[],
): Promise<void> {
  await trx
    .deleteFrom("deal_users")
    .where("deal_id", "=", dealId)
    .where("user_id", "not in", ids)
    .execute();
  await trx
    .insertInto("deal_users")
    .values(ids.map((id) => ({ deal_id: dealId, user_id: id })))
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/** Gives the Deal exactly these lines, in this order. */
async function replaceLines(
  trx: Transaction<Database>,
  dealId: string,
  lines: readonly PricedLine[],
): Promise<void> {
  await trx.deleteFrom("deal_lines").where("deal_id", "=", dealId).execute();
  await trx
    .insertInto("deal_lines")
    .values(
      lines.map((line, index) => ({
        deal_id: dealId,
        product_id: line.productId,
        position: index + 1,
        quantity: String(line.quantity),
        price: line.price,
      })),
    )
    .execute();
}

/** Whether an edit changes anything of the Deal. */
function changesAnything(before: Deal, fields: Omit<DealUpdateData, "version">): boolean {
  const differs = <T>(value: T | undefined, current: T): boolean =>
    value !== undefined && value !== current;
  const sameUsers =
    fields.userIds === undefined ||
    (fields.userIds.length === before.users.length &&
      fields.userIds.every((id) => before.users.some((user) => user.id === id)));
  return (
    differs(fields.title, before.title) ||
    differs(fields.expectedCloseDate, before.expectedCloseDate) ||
    differs(fields.stageId, before.stage?.id) ||
    !sameUsers ||
    (fields.lines !== undefined && !sameLines(fields.lines, before.lines)) ||
    (fields.discount !== undefined && !sameDiscount(fields.discount, before.discount))
  );
}

/** The fields of a Deal that History lists by value, named as the API names them. */
const DEAL_FIELDS = ["title", "expectedCloseDate", "stage", "discount"] as const;

/**
 * What changed between two versions of a Deal, for its History; `before` is null for one being
 * opened. The Stage is named as it was called at the time, and the Discount as `discountText`
 * writes it. Each User removed or added is a change of its own (`users`), and so is each line
 * removed, added or given another quantity (`lines`, as `lineText` writes it).
 */
function dealChanges(before: Deal | null, after: Deal): HistoryChange[] {
  const values = (deal: Deal) => ({
    title: deal.title,
    expectedCloseDate: deal.expectedCloseDate,
    stage: deal.stage?.name ?? null,
    discount: discountText(deal.discount),
  });
  const wasUsers = before?.users ?? [];
  return [
    ...changedFields(DEAL_FIELDS, before === null ? null : values(before), values(after)),
    ...wasUsers
      .filter((user) => !after.users.some((other) => other.id === user.id))
      .map((user) => ({ field: "users", old: user.displayName, new: null })),
    ...after.users
      .filter((user) => !wasUsers.some((other) => other.id === user.id))
      .map((user) => ({ field: "users", old: null, new: user.displayName })),
    ...lineChanges(before?.lines ?? [], after.lines),
  ];
}

/**
 * A Deal's History, newest first: 404 if there is no such Deal. Every User reads an active one's;
 * an archived one's only an Admin or an Owner of its Company.
 */
export async function dealHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  reader: Actor,
  currency: string,
): Promise<HistoryPage> {
  if ((await findReadable(db, id, reader, currency)) === undefined) throw notFound("The Deal");
  return readHistory(db, { dealId: id }, query);
}

// ---------- Archiving ----------

/**
 * Archives an active Deal on its own, open, won or lost: 404 if there is no such active Deal, 403
 * unless the actor is an Admin or an Owner of its Company, 409 if it is no longer at the version
 * the client loaded. It stops counting for the Relationships, which are recomputed with it as
 * their cause.
 */
export async function archiveDeal(
  db: Db,
  id: string,
  { version, note }: DealArchiveData,
  actor: Actor,
  today: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const deal = await trx
      .selectFrom("deals")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    // No such Deal, an archived one, or one of an archived Company (archived along with it).
    if (company?.archived_at !== null || deal === undefined) throw notFound("The Deal");
    await requireAdminPowers(trx, [company.id], actor);
    if (deal.version !== version) throw staleVersion();

    await trx.updateTable("deals").set(archived("on its own")).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { dealId: id },
      kind: "archived",
      userId: actor.id,
      changes: [],
      note,
    });
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, actor.id, today);
  });
}

/**
 * Restores an archived Deal: 404 if there is no such archived Deal, 403 unless the actor is an
 * Admin or an Owner of its Company, 409 (`company-archived`) while its Company is archived,
 * whatever the version, and 409 if it is no longer at the version the client loaded. It counts for
 * the Relationships again, which are recomputed with it as their cause.
 */
export async function restoreDeal(
  db: Db,
  id: string,
  { version, note }: DealArchiveData,
  actor: Actor,
  currency: string,
  today: string,
): Promise<Deal> {
  return db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const deal = await trx
      .selectFrom("deals")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is not", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined || deal === undefined) throw notArchived("The archived Deal");
    await requireAdminPowers(trx, [company.id], actor);
    // Reloading wouldn't help while its Company is archived, so that is said first.
    if (company.archived_at !== null) throw companyArchived(company.name, "Deal");
    if (deal.version !== version) throw staleVersion();

    await trx.updateTable("deals").set(RESTORED).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { dealId: id },
      kind: "restored",
      userId: actor.id,
      changes: [],
      note,
    });
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, actor.id, today);
    const restored = await findDeal(trx, id, currency);
    if (restored === undefined) throw new Error("The restored Deal could not be read back");
    return restored;
  });
}

/**
 * Locks the Company of a Deal, active or archived, `for update`, as every recompute of its
 * Relationships locks it; undefined if there is no such Deal.
 */
function lockCompanyOf(trx: Transaction<Database>, dealId: string) {
  return trx
    .selectFrom("companies")
    .select(["id", "name", "archived_at"])
    .where("id", "=", (eb) => eb.selectFrom("deals").select("company_id").where("id", "=", dealId))
    .forUpdate()
    .executeTakeFirst();
}

/** What archiving sets on a Deal: archived on its own, or along with its Company. */
function archived(how: "on its own" | "along with its Company"): UpdateObject<Database, "deals"> {
  return {
    archived_at: sql`now()`,
    archived_along_with_company: how === "along with its Company",
    version: sql`version + 1`,
    updated_at: sql`now()`,
  };
}

/** What restoring sets on a Deal. */
const RESTORED: UpdateObject<Database, "deals"> = {
  archived_at: null,
  archived_along_with_company: null,
  version: sql`version + 1`,
  updated_at: sql`now()`,
};

/**
 * Archives the active Deals of a Company being archived, open, won or lost, each with an entry in
 * its own History that points to the Company's. They still count for the Relationships, which
 * don't change. The caller has locked the Company.
 */
export async function archiveDealsAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const archivedIds = await cascade.trx
    .updateTable("deals")
    .set(archived("along with its Company"))
    .where("company_id", "=", cascade.companyId)
    .where("archived_at", "is", null)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "archived",
    archivedIds.map(({ id }) => ({ dealId: id })),
  );
}

/**
 * Restores the Deals archived along with a Company being restored, each with an entry in its own
 * History that points to the Company's. Those archived on their own stay archived. The caller has
 * locked the Company.
 */
export async function restoreDealsAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const restoredIds = await cascade.trx
    .updateTable("deals")
    .set(RESTORED)
    .where("company_id", "=", cascade.companyId)
    .where("archived_along_with_company", "=", true)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "restored",
    restoredIds.map(({ id }) => ({ dealId: id })),
  );
}

// ---------- Lists ----------

/** A Company's Deals, newest first: 404 if there is no such active Company. */
export async function companyDeals(
  db: Db,
  companyId: string,
  query: DealQueryData,
  currency: string,
): Promise<DealPage> {
  const company = await db
    .selectFrom("companies")
    .select("id")
    .where("id", "=", companyId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (company === undefined) throw notFound("The company");
  const rows = dealRows(db).where("d.company_id", "=", companyId);
  const [items, count] = await Promise.all([
    rows
      .orderBy("d.created_at", "desc")
      .orderBy("d.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: await withDetails(db, items, currency), total: count.total };
}

/**
 * The pipeline: the Deals asked for at active Companies, in pages, open ones by Stage and then by
 * expected close date, then won and lost ones, most recently decided first; and every Stage, in
 * order, with the count and total of those Deals that stand in it, across all pages.
 */
export async function dealPipeline(
  db: Db,
  query: DealPipelineQueryData,
  currency: string,
): Promise<DealPipeline> {
  const { stageId, userId } = query;
  const rows = dealRows(db)
    .where("d.state", "in", query.state)
    .$if(stageId !== undefined, (qb) => qb.where("d.stage_id", "=", stageId ?? ""))
    .$if(userId !== undefined, (qb) =>
      qb.where((eb) =>
        eb.exists(
          eb
            .selectFrom("deal_users as du")
            .select("du.deal_id")
            .whereRef("du.deal_id", "=", "d.id")
            .where("du.user_id", "=", userId ?? ""),
        ),
      ),
    );
  const [items, count, inStages, stages] = await Promise.all([
    rows
      .orderBy(sql`d.state <> 'open'`)
      .orderBy("s.position")
      .orderBy("d.decided_at", "desc")
      .orderBy("d.expected_close_on")
      .orderBy("d.created_at")
      .orderBy("d.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
    rows
      .where("d.state", "=", "open")
      .clearSelect()
      .select(["d.id", "d.stage_id", "d.discount_percent", "d.discount_amount"])
      .execute(),
    db.selectFrom("stages").select(["id", "name", "position"]).orderBy("position").execute(),
  ]);

  const lines =
    inStages.length === 0
      ? []
      : await db
          .selectFrom("deal_lines")
          .select(["deal_id", "price", sql<string>`quantity::text`.as("quantity")])
          .where(
            "deal_id",
            "in",
            inStages.map((row) => row.id),
          )
          .execute();
  const sums = new Map<string, { count: number; total: bigint }>();
  for (const row of inStages) {
    const { total } = totals(
      lines
        .filter((line) => line.deal_id === row.id)
        .map((line) => lineAmount(line.price, line.quantity)),
      discountOf(row),
    );
    const sum = sums.get(row.stage_id ?? "") ?? { count: 0, total: 0n };
    sums.set(row.stage_id ?? "", { count: sum.count + 1, total: sum.total + total });
  }

  return {
    currency,
    stages: stages.map((stage) => {
      const sum = sums.get(stage.id) ?? { count: 0, total: 0n };
      return { stage, count: sum.count, total: Number(sum.total) };
    }),
    items: await withDetails(db, items, currency),
    total: count.total,
  };
}

/**
 * The archived Deals, most recently archived first, with whether each was archived along with its
 * Company and whether that Company is archived. For the Archived view: those of the Companies the
 * reader has an Admin's powers at.
 */
export async function listArchivedDeals(
  db: Db,
  query: ArchivedDealQueryData,
  reader: Actor,
  currency: string,
): Promise<ArchivedDealPage> {
  const rows = dealRows(db, "archived").where((eb) =>
    readerHasAdminPowersAt(db, reader, eb.ref("d.company_id")),
  );
  const [page, count] = await Promise.all([
    rows
      .orderBy("d.archived_at", "desc")
      .orderBy("d.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  const deals = await withDetails(db, page, currency);
  return {
    items: page.map((row, index): ArchivedDeal => {
      const deal = deals[index];
      if (deal === undefined || row.archived_at === null) {
        throw new Error("Expected an archived Deal");
      }
      return {
        ...deal,
        company: { ...deal.company, archived: row.company_archived_at !== null },
        archivedAt: row.archived_at.toISOString(),
        archivedAlongWithCompany: row.archived_along_with_company === true,
      };
    }),
    total: count.total,
  };
}

// ---------- Reading ----------

/** Which Deals to read: active ones at active Companies, archived ones, or any. */
type Visible = "active" | "archived" | "any";

/**
 * Deals, active ones at active Companies unless `visible` says otherwise, with their Company,
 * Stage and who opened them.
 */
function dealRows(db: Db | Transaction<Database>, visible: Visible = "active") {
  const rows = db
    .selectFrom("deals as d")
    .innerJoin("companies as c", "c.id", "d.company_id")
    .innerJoin("users as creator", "creator.id", "d.created_by")
    .leftJoin("stages as s", "s.id", "d.stage_id")
    .leftJoin("users as decider", "decider.id", "d.decided_by")
    .select([
      "d.id",
      "d.company_id",
      "c.name as company_name",
      "d.title",
      // A calendar day as text, so that no time zone can shift it to another day.
      sql<string>`to_char(d.expected_close_on, 'YYYY-MM-DD')`.as("expected_close_date"),
      "d.state",
      "s.id as stage_id",
      "s.name as stage_name",
      "s.position as stage_position",
      "d.discount_percent",
      "d.discount_amount",
      "creator.id as creator_id",
      "creator.display_name as creator_name",
      "creator.deactivated_at as creator_deactivated_at",
      "decider.id as decider_id",
      "decider.display_name as decider_name",
      "decider.deactivated_at as decider_deactivated_at",
      "d.decided_at",
      "d.created_at",
      "d.updated_at",
      "d.version",
      "d.archived_at",
      "d.archived_along_with_company",
      "c.archived_at as company_archived_at",
    ]);
  // Archiving a Company archives its Deals, so an active one's Company is active too.
  if (visible === "active") {
    return rows.where("d.archived_at", "is", null).where("c.archived_at", "is", null);
  }
  if (visible === "archived") return rows.where("d.archived_at", "is not", null);
  return rows;
}

type DealRow = Awaited<ReturnType<ReturnType<typeof dealRows>["execute"]>>[number];

/** One active Deal; undefined if there is none. */
async function findDeal(
  db: Db | Transaction<Database>,
  id: string,
  currency: string,
): Promise<Deal | undefined> {
  const rows = await dealRows(db).where("d.id", "=", id).execute();
  const [deal] = await withDetails(db, rows, currency);
  return deal;
}

/** The Deals of these rows, in the same order, with their Users, lines and totals. */
async function withDetails(
  db: Db | Transaction<Database>,
  rows: DealRow[],
  currency: string,
): Promise<Deal[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [users, lines] = await Promise.all([
    db
      .selectFrom("deal_users as du")
      .innerJoin("users as u", "u.id", "du.user_id")
      .select(["du.deal_id", "u.id", "u.display_name", "u.deactivated_at"])
      .where("du.deal_id", "in", ids)
      .orderBy(sql`lower(u.display_name)`)
      .orderBy("u.id")
      .execute(),
    db
      .selectFrom("deal_lines as l")
      .innerJoin("products as p", "p.id", "l.product_id")
      .select([
        "l.deal_id",
        "p.id",
        "p.name",
        "p.retired_at",
        // Without trailing zeros, as the client sent it: 2.5, not 2.500.
        sql<string>`trim_scale(l.quantity)::text`.as("quantity"),
        "l.price",
      ])
      .where("l.deal_id", "in", ids)
      .orderBy("l.position")
      .execute(),
  ]);

  return rows.map((row): Deal => {
    const discount = discountOf(row);
    const priced = withTotals(
      lines.filter((line) => line.deal_id === row.id),
      discount,
    );
    return {
      id: row.id,
      company: { id: row.company_id, name: row.company_name },
      title: row.title,
      users: users
        .filter((user) => user.deal_id === row.id)
        .map((user) => ({
          id: user.id,
          displayName: user.display_name,
          deactivated: user.deactivated_at !== null,
        })),
      expectedCloseDate: row.expected_close_date,
      state: row.state,
      stage:
        row.stage_id === null || row.stage_name === null || row.stage_position === null
          ? null
          : { id: row.stage_id, name: row.stage_name, position: row.stage_position },
      lines: priced.lines,
      discount,
      currency,
      subtotal: priced.subtotal,
      discountAmount: priced.discountAmount,
      total: priced.total,
      decided:
        row.decider_id === null || row.decider_name === null || row.decided_at === null
          ? null
          : {
              by: {
                id: row.decider_id,
                displayName: row.decider_name,
                deactivated: row.decider_deactivated_at !== null,
              },
              at: row.decided_at.toISOString(),
            },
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

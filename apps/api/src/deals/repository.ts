import {
  hasAdminPowersEverywhere,
  lineAmount,
  totals,
  type Deal,
  type DealCreateData,
  type DealPage,
  type DealPipeline,
  type DealPipelineQueryData,
  type DealQueryData,
  type DealUpdateData,
  type Discount,
  type HistoryChange,
  type HistoryPage,
  type HistoryQueryData,
} from "@customcrm/shared";
import { sql, type Transaction } from "kysely";
import type { Actor } from "../auth/actor.ts";
import { userErrors } from "../contacts/people.ts";
import { recomputeRelationships } from "../contacts/relationships.ts";
import type { Database, Db } from "../db/database.ts";
import { changedFields, readHistory, recordChange } from "../history/history.ts";
import {
  cannotDecideDeal,
  dealDecided,
  invalidRequest,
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
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, openedBy);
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

/** One Deal: 404 if there is none. */
export async function getDeal(db: Db, id: string, currency: string): Promise<Deal> {
  const deal = await findDeal(db, id, currency);
  if (deal === undefined) throw notFound("The Deal");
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
    // The Company `for update`, as every recompute of its Relationships locks it.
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
      .forUpdate()
      .executeTakeFirst();
    const before = await findDeal(trx, id, currency);
    if (current === undefined || before === undefined) throw notFound("The Deal");
    if (!(await mayDecide(trx, company.id, actor))) throw cannotDecideDeal();
    if (current.state !== "open") throw dealDecided(current.state);
    if (current.version !== version) throw staleVersion();

    await trx
      .updateTable("deals")
      .set({
        state: "lost",
        stage_id: null,
        decided_by: actor.id,
        decided_at: now,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();

    const after = await findDeal(trx, id, currency);
    if (after === undefined) throw new Error("The lost Deal could not be read back");
    await recordChange(trx, {
      record: { dealId: id },
      kind: "edited",
      userId: actor.id,
      changes: [{ field: "state", old: "open", new: "lost" }, ...dealChanges(before, after)],
    });
    await recomputeRelationships(trx, company.id, { kind: "deal", id }, actor.id);
    return after;
  });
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

/** A line as it is stored: its Product, quantity and the price it keeps. */
interface PricedLine {
  productId: string;
  quantity: number;
  price: number;
}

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

  let priced: PricedLine[] | undefined;
  if (input.lines !== undefined) {
    const lines = input.lines;
    const products = await trx
      .selectFrom("products")
      .select(["id", "name", "price", "retired_at"])
      .where(
        "id",
        "in",
        lines.map((line) => line.productId),
      )
      .forShare()
      .execute();
    const byId = new Map(products.map((row) => [row.id, row]));
    priced = [];
    lines.forEach((line, index) => {
      const path = `/lines/${String(index)}/productId`;
      const product = byId.get(line.productId);
      if (product === undefined) {
        errors.push({ path, message: "There is no such Product." });
        return;
      }
      const keptPrice = kept.prices.get(line.productId);
      if (keptPrice === undefined && product.retired_at !== null) {
        errors.push({ path, message: `${product.name} has been retired.` });
        return;
      }
      priced?.push({ ...line, price: keptPrice ?? product.price });
    });
    // Amounts travel as JSON numbers, so a Deal can't be worth more than they count exactly.
    if (errors.length === 0) {
      const { subtotal } = totals(
        priced.map((line) => lineAmount(line.price, String(line.quantity))),
        null,
      );
      if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
        errors.push({
          path: "/lines",
          message: "These lines are worth more than the CRM can count.",
        });
      }
    }
  }

  if (errors.length > 0) throw invalidRequest(400, errors);
  return priced;
}

/** The Discount's columns: a percentage, an amount, or neither. */
function discountColumns(discount: Discount | null): {
  discount_percent: string | null;
  discount_amount: number | null;
} {
  return {
    discount_percent: discount?.kind === "percent" ? String(discount.value) : null,
    discount_amount: discount?.kind === "amount" ? discount.value : null,
  };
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
  const sameLines =
    fields.lines === undefined ||
    (fields.lines.length === before.lines.length &&
      fields.lines.every(
        (line, index) =>
          before.lines[index]?.product.id === line.productId &&
          before.lines[index].quantity === line.quantity,
      ));
  const sameDiscount =
    fields.discount === undefined ||
    (fields.discount === null
      ? before.discount === null
      : before.discount?.kind === fields.discount.kind &&
        before.discount.value === fields.discount.value);
  return (
    differs(fields.title, before.title) ||
    differs(fields.expectedCloseDate, before.expectedCloseDate) ||
    differs(fields.stageId, before.stage?.id) ||
    !sameUsers ||
    !sameLines ||
    !sameDiscount
  );
}

/** "10%" for a percentage; the amount in the minor unit ("500") for an amount. */
function discountText(discount: Discount | null): string | null {
  if (discount === null) return null;
  return discount.kind === "percent" ? `${String(discount.value)}%` : String(discount.value);
}

/** "Licence × 2.5": a line as History names it. */
function lineText(line: Deal["lines"][number]): string {
  return `${line.product.name} × ${String(line.quantity)}`;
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
  const wasLines = before?.lines ?? [];
  return [
    ...changedFields(DEAL_FIELDS, before === null ? null : values(before), values(after)),
    ...wasUsers
      .filter((user) => !after.users.some((other) => other.id === user.id))
      .map((user) => ({ field: "users", old: user.displayName, new: null })),
    ...after.users
      .filter((user) => !wasUsers.some((other) => other.id === user.id))
      .map((user) => ({ field: "users", old: null, new: user.displayName })),
    ...wasLines
      .filter((line) => !after.lines.some((other) => other.product.id === line.product.id))
      .map((line) => ({ field: "lines", old: lineText(line), new: null })),
    ...after.lines.flatMap((line): HistoryChange[] => {
      const was = wasLines.find((other) => other.product.id === line.product.id);
      if (was === undefined) return [{ field: "lines", old: null, new: lineText(line) }];
      if (was.quantity !== line.quantity) {
        return [{ field: "lines", old: lineText(was), new: lineText(line) }];
      }
      return [];
    }),
  ];
}

/** A Deal's History, newest first: 404 if there is no such Deal. */
export async function dealHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  currency: string,
): Promise<HistoryPage> {
  if ((await findDeal(db, id, currency)) === undefined) throw notFound("The Deal");
  return readHistory(db, { dealId: id }, query);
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

// ---------- Reading ----------

/** A Deal's Discount from its columns. */
function discountOf(row: {
  discount_percent: string | null;
  discount_amount: number | null;
}): Discount | null {
  if (row.discount_percent !== null)
    return { kind: "percent", value: Number(row.discount_percent) };
  if (row.discount_amount !== null) return { kind: "amount", value: row.discount_amount };
  return null;
}

/** Deals at active Companies, with their Company, Stage and who opened them. */
function dealRows(db: Db | Transaction<Database>) {
  return db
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
    ])
    .where("c.archived_at", "is", null);
}

type DealRow = Awaited<ReturnType<ReturnType<typeof dealRows>["execute"]>>[number];

/** One Deal at an active Company; undefined if there is none. */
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
    const dealLines = lines
      .filter((line) => line.deal_id === row.id)
      .map((line) => ({
        product: { id: line.id, name: line.name, retired: line.retired_at !== null },
        quantity: Number(line.quantity),
        price: line.price,
        amount: lineAmount(line.price, line.quantity),
      }));
    const discount = discountOf(row);
    const sums = totals(
      dealLines.map((line) => line.amount),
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
      lines: dealLines.map((line) => ({ ...line, amount: Number(line.amount) })),
      discount,
      currency,
      subtotal: Number(sums.subtotal),
      discountAmount: Number(sums.discountAmount),
      total: Number(sums.total),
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

import {
  hasAdminPowersEverywhere,
  lineAmount,
  type HistoryChange,
  type HistoryPage,
  type HistoryQueryData,
  type Supply,
  type SupplyCreateData,
  type SupplyLinePage,
  type SupplyLineQueryData,
  type SupplyListQueryData,
  type SupplyMergeData,
  type SupplyPage,
  type SupplyUpdateData,
} from "@customcrm/shared";
import { sql, type ExpressionBuilder, type Transaction } from "kysely";
import type { Actor } from "../auth/actor.ts";
import { likePattern } from "../contacts/repository.ts";
import { supplyLineText } from "../contracts/supply-lines.ts";
import type { Database, Db } from "../db/database.ts";
import { readHistory, recordChange } from "../history/history.ts";
import {
  duplicate,
  invalidRequest,
  notFound,
  ownerOfACompanyRequired,
  roleRequired,
  staleVersion,
  suppliesOnOneContract,
} from "../http/errors.ts";

/*
 * Supplies (see GLOSSARY.md, Supply): the shared list of what the Team buys. Owners of any Company
 * and Admins add Supplies and other names to them while entering supplier Contracts; any User
 * reads them. Inputs here have already been parsed by the shared Zod schemas: trimmed, validated.
 */

/**
 * Refuses with 403 unless the actor is an Admin or owns a Company, active or archived. Locks the
 * Owner row it reads, so the actor can't stop being an Owner until the change is made.
 */
async function requireOwnerOfACompany(trx: Transaction<Database>, actor: Actor): Promise<void> {
  if (hasAdminPowersEverywhere(actor.role)) return;
  const owned = await trx
    .selectFrom("company_owners")
    .select("company_id")
    .where("user_id", "=", actor.id)
    .limit(1)
    .forShare()
    .executeTakeFirst();
  if (owned === undefined) throw ownerOfACompanyRequired();
}

/**
 * Refuses names any Supply already has, compared case-insensitively: 409 (`duplicate`) at the
 * first one, naming the Supply that has it. `paths` gives each name's place in the request body.
 */
async function refuseTakenNames(
  trx: Transaction<Database>,
  names: readonly string[],
  paths: readonly string[],
): Promise<void> {
  const taken = await trx
    .selectFrom("supply_names as n")
    .innerJoin("supply_names as p", (join) =>
      join.onRef("p.supply_id", "=", "n.supply_id").on("p.is_primary", "=", true),
    )
    .select([sql<string>`lower(n.name)`.as("key"), "p.name as primary_name"])
    .where(
      sql<string>`lower(n.name)`,
      "in",
      names.map((name) => name.toLowerCase()),
    )
    .execute();
  const index = names.findIndex((name) => taken.some((row) => row.key === name.toLowerCase()));
  const clash = taken.find((row) => row.key === names[index]?.toLowerCase());
  if (clash !== undefined) {
    throw duplicate(
      paths[index] ?? "/name",
      `${names[index] ?? ""} is already a name of ${clash.primary_name}.`,
    );
  }
}

/** A name taken by someone else between the check and the insert: the database refuses it. */
function raceLost(path: string): (error: unknown) => never {
  return (error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "23505") {
      throw duplicate(path, "Another Supply already has this name.");
    }
    throw error;
  };
}

/**
 * Adds a Supply with its primary name and unit: 403 unless the actor is an Admin or owns a
 * Company, 409 if any Supply already has that name.
 */
export async function addSupply(
  db: Db,
  { name, unit }: SupplyCreateData,
  actor: Actor,
): Promise<Supply> {
  return db.transaction().execute(async (trx) => {
    await requireOwnerOfACompany(trx, actor);
    await refuseTakenNames(trx, [name], ["/name"]);
    const { id } = await trx
      .insertInto("supplies")
      .values({ unit, created_by: actor.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("supply_names")
      .values({ supply_id: id, name, is_primary: true })
      .execute()
      .catch(raceLost("/name"));
    await recordChange(trx, {
      record: { supplyId: id },
      kind: "created",
      userId: actor.id,
      changes: [
        { field: "name", old: null, new: name },
        { field: "unit", old: null, new: unit },
      ],
    });
    return findSupply(trx, id);
  });
}

/**
 * Edits a Supply: 404 if there is none; 403 unless the actor is an Admin, or owns a Company and
 * only adds names; 409 if it is no longer at the version the client loaded, or if any Supply (this
 * one included) already has a name it is given; 400 for a name to remove that isn't one of its
 * other names. Names are removed first, then it is renamed, then names are added. An edit that
 * changes nothing writes nothing.
 */
export async function updateSupply(
  db: Db,
  id: string,
  { version, name, unit, addNames = [], removeNames = [] }: SupplyUpdateData,
  actor: Actor,
): Promise<Supply> {
  return db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom("supplies")
      .select("version")
      .where("id", "=", id)
      .where("merged_into", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (current === undefined) throw notFound("This Supply");
    if (name !== undefined || unit !== undefined || removeNames.length > 0) {
      if (!hasAdminPowersEverywhere(actor.role)) throw roleRequired("admin");
    } else {
      await requireOwnerOfACompany(trx, actor);
    }
    if (current.version !== version) throw staleVersion();
    const before = await findSupply(trx, id);

    const removed = removeNames.flatMap((sent) =>
      before.otherNames.filter((other) => sameName(other, sent)),
    );
    const notThere = removeNames.flatMap((sent, index) =>
      before.otherNames.some((other) => sameName(other, sent))
        ? []
        : [
            {
              path: `/removeNames/${String(index)}`,
              message: `${sent} is not another name of ${before.name}.`,
            },
          ],
    );
    if (notThere.length > 0) throw invalidRequest(400, notThere);
    const renamed = name !== undefined && name !== before.name ? name : undefined;
    const changes: HistoryChange[] = [
      ...(renamed === undefined ? [] : [{ field: "name", old: before.name, new: renamed }]),
      ...(unit === undefined || unit === before.unit
        ? []
        : [{ field: "unit", old: before.unit, new: unit }]),
      ...removed.map((other) => ({ field: "otherNames", old: other, new: null })),
      ...addNames.map((other) => ({ field: "otherNames", old: null, new: other })),
    ];
    if (changes.length === 0) return before;

    if (removed.length > 0) {
      await trx
        .deleteFrom("supply_names")
        .where("supply_id", "=", id)
        .where("is_primary", "=", false)
        .where("name", "in", removed)
        .execute();
    }
    if (renamed !== undefined) {
      // Its own primary name in another case is no clash.
      if (!sameName(renamed, before.name)) await refuseTakenNames(trx, [renamed], ["/name"]);
      await trx
        .updateTable("supply_names")
        .set({ name: renamed })
        .where("supply_id", "=", id)
        .where("is_primary", "=", true)
        .execute()
        .catch(raceLost("/name"));
    }
    if (addNames.length > 0) {
      await refuseTakenNames(
        trx,
        addNames,
        addNames.map((_, index) => `/addNames/${String(index)}`),
      );
      await trx
        .insertInto("supply_names")
        .values(addNames.map((other) => ({ supply_id: id, name: other, is_primary: false })))
        .execute()
        .catch(raceLost("/addNames"));
    }
    await trx
      .updateTable("supplies")
      .set({
        ...(unit === undefined ? {} : { unit }),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
    await recordChange(trx, {
      record: { supplyId: id },
      kind: "edited",
      userId: actor.id,
      changes,
    });
    return findSupply(trx, id);
  });
}

/**
 * Merges another Supply (`supplyId`) into this one, which keeps its name and unit: every Contract
 * line and every name of the other moves to this one, and the other is gone. 404 if either is
 * missing or merged already, 409 if this one is no longer at the version the client loaded, 400
 * for the Supply itself or one with another unit (compared in any case), and 409 while a Contract
 * lists both. Each Contract whose lines move records it in its History, and so does this Supply.
 * Only Admins get here (the route checks).
 */
export async function mergeSupply(
  db: Db,
  id: string,
  { version, supplyId }: SupplyMergeData,
  actor: Actor,
): Promise<Supply> {
  if (supplyId === id) {
    throw invalidRequest(400, [
      { path: "/supplyId", message: "A Supply can't be merged into itself." },
    ]);
  }
  return db.transaction().execute(async (trx) => {
    // Editing a Contract locks its Company, then the Contract, then the Supplies on it: the same
    // order here, so that the two wait for each other rather than deadlock.
    await lockContractsListing(trx, [id, supplyId]);
    const locked = await trx
      .selectFrom("supplies")
      .select(["id", "unit", "version"])
      .where("id", "in", [id, supplyId])
      .where("merged_into", "is", null)
      .orderBy("id")
      .forUpdate()
      .execute();
    const stays = locked.find((row) => row.id === id);
    const goes = locked.find((row) => row.id === supplyId);
    if (stays === undefined || goes === undefined) throw notFound("This Supply");
    if (stays.version !== version) throw staleVersion();
    if (!sameName(stays.unit, goes.unit)) {
      throw invalidRequest(400, [
        {
          path: "/supplyId",
          message: `It is counted in ${goes.unit}, this one in ${stays.unit}. Change one unit first.`,
        },
      ]);
    }
    // A line added between the first lock and the Supplies' locks has committed by now.
    const contractIds = await lockContractsListing(trx, [id, supplyId]);

    const both = await trx
      .selectFrom("contract_lines as l")
      .innerJoin("contracts as k", "k.id", "l.contract_id")
      .innerJoin("companies as c", "c.id", "k.company_id")
      .select("c.name")
      .where("l.supply_id", "in", [id, supplyId])
      .groupBy(["l.contract_id", "c.name"])
      .having((eb) => eb(eb.fn.countAll(), ">", 1))
      .orderBy("c.name")
      .executeTakeFirst();
    if (both !== undefined) throw suppliesOnOneContract(both.name);

    const [survivor, merged] = await Promise.all([findSupply(trx, id), findSupply(trx, supplyId)]);
    const moved = await trx
      .selectFrom("contract_lines")
      .select(["contract_id", sql<string>`trim_scale(quantity)::text`.as("quantity"), "price"])
      .where("supply_id", "=", supplyId)
      .orderBy("contract_id")
      .orderBy("position")
      .execute();

    await trx
      .updateTable("contract_lines")
      .set({ supply_id: id })
      .where("supply_id", "=", supplyId)
      .execute();
    await trx
      .updateTable("supply_names")
      .set({ supply_id: id, is_primary: false })
      .where("supply_id", "=", supplyId)
      .execute();
    await trx
      .updateTable("supplies")
      .set({ merged_into: id, version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", supplyId)
      .execute();
    await trx
      .updateTable("supplies")
      .set({ version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute();

    await recordChange(trx, {
      record: { supplyId: id },
      kind: "edited",
      userId: actor.id,
      changes: [
        { field: "merged", old: null, new: merged.name },
        ...[merged.name, ...merged.otherNames].map((name) => ({
          field: "otherNames",
          old: null,
          new: name,
        })),
      ],
    });
    for (const contractId of contractIds) {
      const lines = moved.filter((line) => line.contract_id === contractId);
      if (lines.length === 0) continue;
      await trx
        .updateTable("contracts")
        .set({ version: sql`version + 1`, updated_at: sql`now()` })
        .where("id", "=", contractId)
        .execute();
      await recordChange(trx, {
        record: { contractId },
        kind: "edited",
        userId: actor.id,
        changes: lines.map((line) => {
          const quantity = Number(line.quantity);
          return {
            field: "supplies",
            old: supplyLineText({ supply: merged, quantity, price: line.price }),
            new: supplyLineText({ supply: survivor, quantity, price: line.price }),
          };
        }),
      });
    }
    return findSupply(trx, id);
  });
}

/**
 * Locks the Companies, then the Contracts, whose lines list any of these Supplies, each in the
 * order of their ids; returns the Contracts' ids in that order.
 */
async function lockContractsListing(
  trx: Transaction<Database>,
  supplyIds: readonly string[],
): Promise<string[]> {
  const listing = (eb: ExpressionBuilder<Database, "contracts">) =>
    eb
      .selectFrom("contract_lines")
      .select("contract_lines.contract_id")
      .where("contract_lines.supply_id", "in", supplyIds);
  await trx
    .selectFrom("companies")
    .select("id")
    .where("id", "in", (eb) =>
      eb.selectFrom("contracts").select("company_id").where("contracts.id", "in", listing),
    )
    .orderBy("id")
    .forUpdate()
    .execute();
  const contracts = await trx
    .selectFrom("contracts")
    .select("id")
    .where("id", "in", listing)
    .orderBy("id")
    .forUpdate()
    .execute();
  return contracts.map((row) => row.id);
}

/** Whether two names are the same name, as Supplies compare them: in any case. */
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** A Supply's History, newest first: 404 if there is none. */
export async function supplyHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
): Promise<HistoryPage> {
  const found = await supplyRows(db).where("s.id", "=", id).executeTakeFirst();
  if (found === undefined) throw notFound("This Supply");
  return readHistory(db, { supplyId: id }, query);
}

/** Supplies by primary name, in pages; `search` keeps those with any name containing it. */
export async function listSupplies(db: Db, query: SupplyListQueryData): Promise<SupplyPage> {
  const search = query.search ?? "";
  const rows = supplyRows(db).$if(search !== "", (q) =>
    q.where((eb) =>
      eb.exists(
        eb
          .selectFrom("supply_names as any_name")
          .select("any_name.supply_id")
          .whereRef("any_name.supply_id", "=", "s.id")
          .where("any_name.name", "ilike", likePattern(search)),
      ),
    ),
  );
  const [items, count] = await Promise.all([
    rows
      .orderBy(sql`lower(primary_name.name)`)
      .orderBy("s.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: items.map(toSupply), total: count.total };
}

/**
 * A Supply's lines across Suppliers, on active Contracts at active Companies, in pages: those running on
 * `today` first (as the Contracts module judges running), then cheapest first. 404 if there is no
 * such Supply.
 */
export async function listSupplyLines(
  db: Db,
  id: string,
  query: SupplyLineQueryData,
  currency: string,
  today: string,
): Promise<SupplyLinePage> {
  const found = await supplyRows(db).where("s.id", "=", id).executeTakeFirst();
  if (found === undefined) throw notFound("This Supply");
  const lines = db
    .selectFrom("contract_lines as l")
    .innerJoin("contracts as k", "k.id", "l.contract_id")
    .innerJoin("companies as c", "c.id", "k.company_id")
    .where("l.supply_id", "=", id)
    .where("k.kind", "=", "supplier")
    .where("k.archived_at", "is", null)
    .where("c.archived_at", "is", null);
  const running = sql<boolean>`(k.starts_on <= ${today}::date
    and (k.ends_on is null or k.ends_on > ${today}::date)
    and (k.runs_until is null or k.runs_until >= ${today}::date))`;
  const [rows, count] = await Promise.all([
    lines
      .select([
        "k.id",
        "k.term",
        sql<string>`to_char(k.starts_on, 'YYYY-MM-DD')`.as("start_date"),
        sql<string | null>`to_char(k.ends_on, 'YYYY-MM-DD')`.as("end_date"),
        sql<string | null>`to_char(k.runs_until, 'YYYY-MM-DD')`.as("runs_until"),
        running.as("running"),
        "c.id as company_id",
        "c.name as company_name",
        // Without trailing zeros, as the client sent it: 2.5, not 2.500.
        sql<string>`trim_scale(l.quantity)::text`.as("quantity"),
        "l.price",
      ])
      .orderBy(running, "desc")
      .orderBy("l.price")
      .orderBy(sql`lower(c.name)`)
      .orderBy("k.starts_on", "desc")
      .orderBy("k.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    lines.select(sql<number>`count(*)::int`.as("total")).executeTakeFirstOrThrow(),
  ]);
  return {
    supply: toSupply(found),
    currency,
    items: rows.map((row) => {
      if (row.term === null) throw new Error("A supplier Contract has a term");
      return {
        contract: {
          id: row.id,
          term: row.term,
          startDate: row.start_date,
          endDate: row.end_date,
          runsUntil: row.runs_until,
          running: row.running,
        },
        supplier: { id: row.company_id, name: row.company_name },
        quantity: Number(row.quantity),
        price: row.price,
        amount: Number(lineAmount(row.price, row.quantity)),
      };
    }),
    total: count.total,
  };
}

/** Supplies with their primary name and their other names, alphabetically. */
function supplyRows(db: Db | Transaction<Database>) {
  return db
    .selectFrom("supplies as s")
    .innerJoin("supply_names as primary_name", (join) =>
      join.onRef("primary_name.supply_id", "=", "s.id").on("primary_name.is_primary", "=", true),
    )
    .select((eb) => [
      "s.id",
      "primary_name.name",
      "s.unit",
      "s.version",
      eb
        .selectFrom("supply_names as other")
        .select(
          sql<
            string[]
          >`coalesce(array_agg(other.name order by lower(other.name)), '{}'::text[])`.as("names"),
        )
        .whereRef("other.supply_id", "=", "s.id")
        .where("other.is_primary", "=", false)
        .as("other_names"),
    ]);
}

type SupplyRow = Awaited<ReturnType<ReturnType<typeof supplyRows>["execute"]>>[number];

function toSupply(row: SupplyRow): Supply {
  return {
    id: row.id,
    name: row.name,
    otherNames: row.other_names ?? [],
    unit: row.unit,
    version: row.version,
  };
}

async function findSupply(trx: Transaction<Database>, id: string): Promise<Supply> {
  const row = await supplyRows(trx).where("s.id", "=", id).executeTakeFirstOrThrow();
  return toSupply(row);
}

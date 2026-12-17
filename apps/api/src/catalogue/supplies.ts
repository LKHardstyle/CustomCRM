import {
  hasAdminPowersEverywhere,
  type Supply,
  type SupplyCreateData,
  type SupplyListQueryData,
  type SupplyPage,
  type SupplyUpdateData,
} from "@customcrm/shared";
import { sql, type Transaction } from "kysely";
import type { Actor } from "../auth/actor.ts";
import { likePattern } from "../contacts/repository.ts";
import type { Database, Db } from "../db/database.ts";
import { duplicate, notFound, ownerOfACompanyRequired, staleVersion } from "../http/errors.ts";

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
    return findSupply(trx, id);
  });
}

/**
 * Adds other names to a Supply: 404 if there is none, 403 unless the actor is an Admin or owns a
 * Company, 409 if it is no longer at the version the client loaded, or if any Supply (this one
 * included) already has one of the names. Either every name is added or none is.
 */
export async function addSupplyNames(
  db: Db,
  id: string,
  { version, addNames }: SupplyUpdateData,
  actor: Actor,
): Promise<Supply> {
  return db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom("supplies")
      .select("version")
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (current === undefined) throw notFound("This Supply");
    await requireOwnerOfACompany(trx, actor);
    if (current.version !== version) throw staleVersion();
    await refuseTakenNames(
      trx,
      addNames,
      addNames.map((_, index) => `/addNames/${String(index)}`),
    );
    await trx
      .insertInto("supply_names")
      .values(addNames.map((name) => ({ supply_id: id, name, is_primary: false })))
      .execute()
      .catch(raceLost("/addNames"));
    await trx
      .updateTable("supplies")
      .set({ version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute();
    return findSupply(trx, id);
  });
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

import type {
  OneTimePeriod,
  Product,
  ProductCreateData,
  ProductListQueryData,
  ProductUpdateData,
  Stage,
  StageCreateData,
  StageUpdateData,
} from "@customcrm/shared";
import { sql, type Selectable, type Transaction } from "kysely";
import type { Database, Db, ProductsTable } from "../db/database.ts";
import {
  cannotRemoveStage,
  duplicate,
  invalidRequest,
  notFound,
  staleVersion,
} from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

/** Each unique constraint: the field in the request body it is about, and a safe message. */
const UNIQUE_FIELDS: Record<string, { path: string; message: string }> = {
  products_active_name_key: {
    path: "/name",
    message: "An active Product with this name already exists.",
  },
  stages_name_key: { path: "/name", message: "A Stage with this name already exists." },
};

/** Turns a unique-constraint violation into a duplicate problem; rethrows anything else. */
function mapUniqueViolation(error: unknown): never {
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    typeof error.constraint === "string"
  ) {
    const field = UNIQUE_FIELDS[error.constraint];
    if (field !== undefined) throw duplicate(field.path, field.message);
  }
  throw error;
}

// ---------- Products ----------

function toProduct(row: Selectable<ProductsTable>): Product {
  return {
    id: row.id,
    name: row.name,
    price: row.price,
    retired: row.retired_at !== null,
    version: row.version,
  };
}

/** The active Products by name, or with `includeRetired` all of them. */
export async function listProducts(
  db: Db,
  { includeRetired }: ProductListQueryData,
): Promise<Product[]> {
  const rows = await db
    .selectFrom("products")
    .selectAll()
    .$if(!includeRetired, (query) => query.where("retired_at", "is", null))
    .orderBy(sql`lower(name)`)
    .orderBy("id")
    .execute();
  return rows.map(toProduct);
}

export async function addProduct(db: Db, { name, price }: ProductCreateData): Promise<Product> {
  const row = await db
    .insertInto("products")
    .values({ name, price })
    .returningAll()
    .executeTakeFirstOrThrow()
    .catch(mapUniqueViolation);
  return toProduct(row);
}

/**
 * Renames, reprices or retires a Product: 404 if there is none, 409 if it is no longer at the
 * version the client loaded. An edit that changes nothing writes nothing.
 */
export async function updateProduct(
  db: Db,
  id: string,
  { version, name, price, retired }: ProductUpdateData,
): Promise<Product> {
  return db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("products")
      .selectAll()
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (before === undefined) throw notFound("This Product");
    if (before.version !== version) throw staleVersion();

    const changes = {
      ...(name === undefined || name === before.name ? {} : { name }),
      ...(price === undefined || price === before.price ? {} : { price }),
      ...(retired === undefined || before.retired_at !== null
        ? {}
        : { retired_at: sql<Date>`now()` }),
    };
    if (Object.keys(changes).length === 0) return toProduct(before);

    const after = await trx
      .updateTable("products")
      .set({ ...changes, version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
    return toProduct(after);
  });
}

// ---------- Stages ----------

const STAGE_COLUMNS = ["id", "name", "position", "version"] as const;

/** Every Stage, in the pipeline's order. */
export async function listStages(db: Db): Promise<Stage[]> {
  return db.selectFrom("stages").select(STAGE_COLUMNS).orderBy("position").execute();
}

/**
 * Every change to the Stages takes this lock first, so that changes run one after another: each
 * sees the list as the one before left it, positions stay 1, 2, 3, … and the last Stage is never
 * removed twice over. Reading the list is never blocked.
 */
async function lockStages(trx: Transaction<Database>): Promise<number> {
  await sql`lock table stages in share row exclusive mode`.execute(trx);
  const { count } = await trx
    .selectFrom("stages")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(count);
}

/** A Stage, once the Stages are locked: 404 if there is none. */
async function findStage(trx: Transaction<Database>, id: string): Promise<Stage> {
  const stage = await trx
    .selectFrom("stages")
    .select(STAGE_COLUMNS)
    .where("id", "=", id)
    .executeTakeFirst();
  if (stage === undefined) throw notFound("This Stage");
  return stage;
}

/** Adds a Stage at the end of the list. */
export async function addStage(db: Db, { name }: StageCreateData): Promise<Stage> {
  return db.transaction().execute(async (trx) => {
    const count = await lockStages(trx);
    return trx
      .insertInto("stages")
      .values({ name, position: count + 1 })
      .returning(STAGE_COLUMNS)
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
  });
}

/**
 * Renames a Stage, or moves it to a position, the Stages in between shifting by one to make room:
 * 404 if there is none, 409 if it is no longer at the version the client loaded, 400 for a
 * position past the end of the list. An edit that changes nothing writes nothing.
 */
export async function updateStage(
  db: Db,
  id: string,
  { version, name, position }: StageUpdateData,
): Promise<Stage> {
  return db.transaction().execute(async (trx) => {
    const count = await lockStages(trx);
    const before = await findStage(trx, id);
    if (before.version !== version) throw staleVersion();
    if (position !== undefined && position > count) {
      throw invalidRequest(400, [
        {
          path: "/position",
          message: `There ${count === 1 ? "is only 1 Stage" : `are only ${String(count)} Stages`}.`,
        },
      ]);
    }

    const rename = name !== undefined && name !== before.name;
    const move = position !== undefined && position !== before.position;
    if (!rename && !move) return before;

    if (move) {
      const from = before.position;
      await trx
        .updateTable("stages")
        .set({ position: position < from ? sql`position + 1` : sql`position - 1` })
        .where("position", ">=", Math.min(from, position))
        .where("position", "<=", Math.max(from, position))
        .where("id", "<>", id)
        .execute();
    }
    return trx
      .updateTable("stages")
      .set({
        ...(rename ? { name } : {}),
        ...(move ? { position } : {}),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .returning(STAGE_COLUMNS)
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
  });
}

const FOREIGN_KEY_REFUSALS = new Set<unknown>(["23001", "23503"]);

/**
 * Removes a Stage, the Stages after it moving up by one: 404 if there is none, 409 if it is the
 * last one or an open Deal stands in it. Whatever stands in a Stage refers to it with
 * `on delete restrict`, so the database refuses to remove a Stage in use.
 */
export async function removeStage(db: Db, id: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const count = await lockStages(trx);
    const stage = await findStage(trx, id);
    if (count === 1) throw cannotRemoveStage("There must always be at least one Stage.");
    await trx
      .deleteFrom("stages")
      .where("id", "=", id)
      .execute()
      .catch((error: unknown) => {
        // 23001 is `on delete restrict`, 23503 `on delete no action`.
        if (error instanceof Error && "code" in error && FOREIGN_KEY_REFUSALS.has(error.code)) {
          throw cannotRemoveStage(
            `Open Deals stand in ${stage.name}. Move them to another Stage first.`,
          );
        }
        throw error;
      });
    await trx
      .updateTable("stages")
      .set({ position: sql`position - 1` })
      .where("position", ">", stage.position)
      .execute();
  });
}

// ---------- The one-time period ----------

export async function getOneTimePeriod(db: Db): Promise<OneTimePeriod> {
  const { months } = await db
    .selectFrom("settings")
    .select("one_time_period_months as months")
    .executeTakeFirstOrThrow();
  return { months };
}

export async function setOneTimePeriod(db: Db, { months }: OneTimePeriod): Promise<OneTimePeriod> {
  await db
    .updateTable("settings")
    .set({ one_time_period_months: months, updated_at: sql`now()` })
    .execute();
  return { months };
}

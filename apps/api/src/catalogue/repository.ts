import type {
  OneTimePeriod,
  Product,
  ProductCreateData,
  ProductListQueryData,
  ProductUpdateData,
  Stage,
} from "@customcrm/shared";
import { sql, type Selectable, type Transaction } from "kysely";
import type { Database, Db, ProductsTable } from "../db/database.ts";
import { duplicate, notFound, staleVersion } from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

/** Each unique constraint: the field in the request body it is about, and a safe message. */
const UNIQUE_FIELDS: Record<string, { path: string; message: string }> = {
  products_active_name_key: {
    path: "/name",
    message: "An active Product with this name already exists.",
  },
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
      ...(retired === undefined || before.retired_at !== null ? {} : { retired_at: sql`now()` }),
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

/** Every Stage, in the pipeline's order. */
export async function listStages(db: Db | Transaction<Database>): Promise<Stage[]> {
  return db
    .selectFrom("stages")
    .select(["id", "name", "position", "version"])
    .orderBy("position")
    .execute();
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

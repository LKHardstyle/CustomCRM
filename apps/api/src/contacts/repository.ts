import type {
  Company,
  CompanyCreateData,
  CompanyUpdateData,
  ContactPerson,
  ContactPersonCreateData,
  ContactPersonUpdateData,
  ListQueryData,
} from "@customcrm/shared";
import { sql, type Selectable, type Transaction } from "kysely";
import type { CompaniesTable, Database, Db, ContactPersonsTable } from "../db/database.ts";
import { duplicate, notFound, staleVersion } from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

export interface Page<T> {
  items: T[];
  total: number;
}

type ListOptions = ListQueryData;

/** Escapes LIKE wildcards so user input is matched literally. */
function likePattern(search: string): string {
  return `%${search.replaceAll(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ---------- Mapping ----------

type CompanyRow = Selectable<CompaniesTable> & { contact_person_count: number };

function toCompany(row: CompanyRow): Company {
  return {
    id: row.id,
    name: row.name,
    legalName: row.legal_name,
    vatId: row.vat_id,
    website: row.website,
    street: row.street,
    postalCode: row.postal_code,
    city: row.city,
    countryCode: row.country_code,
    contactPersonCount: row.contact_person_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  };
}

function toContactPerson(row: Selectable<ContactPersonsTable>): ContactPerson {
  return {
    id: row.id,
    companyId: row.company_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    jobTitle: row.job_title,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  };
}

/** Only the columns a request actually set; `undefined` means "leave unchanged". */
function definedOnly<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function companyColumns(input: Omit<CompanyUpdateData, "version">) {
  return definedOnly({
    name: input.name,
    legal_name: input.legalName,
    vat_id: input.vatId,
    website: input.website,
    street: input.street,
    postal_code: input.postalCode,
    city: input.city,
    country_code: input.countryCode,
  });
}

function contactPersonColumns(input: Omit<ContactPersonUpdateData, "version">) {
  return definedOnly({
    company_id: input.companyId,
    first_name: input.firstName,
    last_name: input.lastName,
    email: input.email,
    phone: input.phone,
    job_title: input.jobTitle,
  });
}

// ---------- Constraint violations ----------

/** Each unique constraint: the field in the request body it is about, and a safe message. */
const UNIQUE_FIELDS: Record<string, { path: string; message: string }> = {
  companies_active_name_key: { path: "/name", message: "A company with this name already exists." },
  contact_persons_active_email_key: {
    path: "/email",
    message: "A Contact person with this email address already exists.",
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

// ---------- Companies ----------

function companyQuery(db: Db | Transaction<Database>) {
  return db
    .selectFrom("companies as c")
    .selectAll("c")
    .select((eb) =>
      eb
        .selectFrom("contact_persons as cp")
        .whereRef("cp.company_id", "=", "c.id")
        .where("cp.archived_at", "is", null)
        .select(sql<number>`count(*)::int`.as("n"))
        .as("contact_person_count"),
    )
    .where("c.archived_at", "is", null);
}

async function findCompany(db: Db | Transaction<Database>, id: string): Promise<Company> {
  const row = await companyQuery(db).where("c.id", "=", id).executeTakeFirst();
  if (row === undefined) throw notFound("The company");
  return toCompany({ ...row, contact_person_count: row.contact_person_count ?? 0 });
}

/** Locks an active company row so it cannot be archived while we attach Contact persons to it. */
async function lockActiveCompany(trx: Transaction<Database>, id: string): Promise<void> {
  const row = await trx
    .selectFrom("companies")
    .select("id")
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forShare()
    .executeTakeFirst();
  if (row === undefined) throw notFound("The company");
}

export async function listCompanies(db: Db, options: ListOptions): Promise<Page<Company>> {
  let query = companyQuery(db);
  if (options.search !== undefined && options.search !== "") {
    const pattern = likePattern(options.search);
    query = query.where((eb) =>
      eb.or([
        eb("c.name", "ilike", pattern),
        eb("c.legal_name", "ilike", pattern),
        eb("c.city", "ilike", pattern),
      ]),
    );
  }

  const [rows, count] = await Promise.all([
    query
      .orderBy(sql`lower(c.name)`)
      .orderBy("c.id")
      .limit(options.limit)
      .offset(options.offset)
      .execute(),
    query
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);

  return {
    items: rows.map((row) =>
      toCompany({ ...row, contact_person_count: row.contact_person_count ?? 0 }),
    ),
    total: count.total,
  };
}

export function getCompany(db: Db, id: string): Promise<Company> {
  return findCompany(db, id);
}

export async function createCompany(db: Db, input: CompanyCreateData): Promise<Company> {
  const { name, ...rest } = input;
  const row = await db
    .insertInto("companies")
    .values({ ...companyColumns(rest), name })
    .returningAll()
    .executeTakeFirstOrThrow()
    .catch(mapUniqueViolation);
  return toCompany({ ...row, contact_person_count: 0 });
}

export async function updateCompany(
  db: Db,
  id: string,
  input: CompanyUpdateData,
): Promise<Company> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("companies")
      .set({
        ...companyColumns(fields),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .where("version", "=", version)
      .returning("id")
      .executeTakeFirst()
      .catch(mapUniqueViolation);
    if (updated === undefined) {
      await findCompany(trx, id); // 404 if gone
      throw staleVersion();
    }
    return findCompany(trx, id);
  });
}

/** Archives the company and every active Contact person working there, atomically. */
export async function archiveCompany(db: Db, id: string, version: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const archived = await trx
      .updateTable("companies")
      .set({ archived_at: sql`now()`, version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .where("version", "=", version)
      .returning("id")
      .executeTakeFirst();
    if (archived === undefined) {
      await findCompany(trx, id);
      throw staleVersion();
    }
    await trx
      .updateTable("contact_persons")
      .set({ archived_at: sql`now()`, version: sql`version + 1`, updated_at: sql`now()` })
      .where("company_id", "=", id)
      .where("archived_at", "is", null)
      .execute();
  });
}

// ---------- Contact persons ----------

async function findContactPerson(
  db: Db | Transaction<Database>,
  id: string,
): Promise<ContactPerson> {
  const row = await db
    .selectFrom("contact_persons")
    .selectAll()
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (row === undefined) throw notFound("The Contact person");
  return toContactPerson(row);
}

export async function listContactPersons(
  db: Db,
  companyId: string,
  options: ListOptions,
): Promise<Page<ContactPerson>> {
  await findCompany(db, companyId);

  let query = db
    .selectFrom("contact_persons")
    .where("company_id", "=", companyId)
    .where("archived_at", "is", null);
  if (options.search !== undefined && options.search !== "") {
    const pattern = likePattern(options.search);
    query = query.where((eb) =>
      eb.or([
        eb("first_name", "ilike", pattern),
        eb("last_name", "ilike", pattern),
        eb("email", "ilike", pattern),
        eb("job_title", "ilike", pattern),
      ]),
    );
  }

  const [rows, count] = await Promise.all([
    query
      .selectAll()
      .orderBy(sql`lower(last_name)`)
      .orderBy(sql`lower(first_name)`)
      .orderBy("id")
      .limit(options.limit)
      .offset(options.offset)
      .execute(),
    query.select(sql<number>`count(*)::int`.as("total")).executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map(toContactPerson), total: count.total };
}

export function getContactPerson(db: Db, id: string): Promise<ContactPerson> {
  return findContactPerson(db, id);
}

export async function createContactPerson(
  db: Db,
  companyId: string,
  input: ContactPersonCreateData,
): Promise<ContactPerson> {
  const { firstName, lastName, ...rest } = input;
  return db.transaction().execute(async (trx) => {
    await lockActiveCompany(trx, companyId);
    const row = await trx
      .insertInto("contact_persons")
      .values({
        ...contactPersonColumns(rest),
        company_id: companyId,
        first_name: firstName,
        last_name: lastName,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
    return toContactPerson(row);
  });
}

export async function updateContactPerson(
  db: Db,
  id: string,
  input: ContactPersonUpdateData,
): Promise<ContactPerson> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    if (fields.companyId !== undefined) await lockActiveCompany(trx, fields.companyId);
    const row = await trx
      .updateTable("contact_persons")
      .set({
        ...contactPersonColumns(fields),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .where("version", "=", version)
      .returningAll()
      .executeTakeFirst()
      .catch(mapUniqueViolation);
    if (row === undefined) {
      await findContactPerson(trx, id);
      throw staleVersion();
    }
    return toContactPerson(row);
  });
}

export async function archiveContactPerson(db: Db, id: string, version: number): Promise<void> {
  const archived = await db
    .updateTable("contact_persons")
    .set({ archived_at: sql`now()`, version: sql`version + 1`, updated_at: sql`now()` })
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .where("version", "=", version)
    .returning("id")
    .executeTakeFirst();
  if (archived === undefined) {
    await findContactPerson(db, id);
    throw staleVersion();
  }
}

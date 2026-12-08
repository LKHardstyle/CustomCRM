import type {
  Company,
  CompanyCreateData,
  CompanyUpdateData,
  ContactPerson,
  ContactPersonCreateData,
  ContactPersonUpdateData,
  HistoryPage,
  HistoryQueryData,
  ListQueryData,
} from "@customcrm/shared";
import { sql, type Selectable, type Transaction } from "kysely";
import type { CompaniesTable, Database, Db, ContactPersonsTable } from "../db/database.ts";
import { changedFields, readHistory, recordChange } from "../history/history.ts";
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

// ---------- History ----------

/** The fields of a Company that History records, in the order it lists them. */
const COMPANY_FIELDS = [
  "name",
  "legalName",
  "vatId",
  "website",
  "street",
  "postalCode",
  "city",
  "countryCode",
] as const satisfies readonly (keyof Company)[];

/** The fields of a Contact person that History records, in the order it lists them. */
const CONTACT_PERSON_FIELDS = [
  "companyId",
  "firstName",
  "lastName",
  "email",
  "phone",
  "jobTitle",
] as const satisfies readonly (keyof ContactPerson)[];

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

/**
 * A record's History: 404 if there is no such record, or if it is archived and the reader may
 * not see archived records.
 */
async function recordHistory(
  db: Db,
  table: "companies" | "contact_persons",
  id: string,
  query: HistoryQueryData,
  includeArchived: boolean,
): Promise<HistoryPage> {
  let exists = db.selectFrom(table).select("id").where("id", "=", id);
  if (!includeArchived) exists = exists.where("archived_at", "is", null);
  if ((await exists.executeTakeFirst()) === undefined) {
    throw notFound(table === "companies" ? "The company" : "The Contact person");
  }
  return readHistory(
    db,
    table === "companies" ? { companyId: id } : { contactPersonId: id },
    query,
  );
}

/** A Company's History. An archived Company's only for someone who may see archived records. */
export function companyHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  includeArchived: boolean,
): Promise<HistoryPage> {
  return recordHistory(db, "companies", id, query, includeArchived);
}

export async function createCompany(
  db: Db,
  input: CompanyCreateData,
  userId: string,
): Promise<Company> {
  const { name, ...rest } = input;
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto("companies")
      .values({ ...companyColumns(rest), name })
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
    const company = toCompany({ ...row, contact_person_count: 0 });
    await recordChange(trx, {
      record: { companyId: company.id },
      kind: "created",
      userId,
      changes: changedFields(COMPANY_FIELDS, null, company),
    });
    return company;
  });
}

/**
 * Locks an active company row for a change and returns it as it is now: 404 if there is no such
 * active company, 409 if it is no longer at the version the client loaded.
 */
async function lockCompanyForChange(
  trx: Transaction<Database>,
  id: string,
  version: number,
): Promise<Company> {
  const row = await trx
    .selectFrom("companies")
    .select("version")
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw notFound("The company");
  if (row.version !== version) throw staleVersion();
  return findCompany(trx, id);
}

export async function updateCompany(
  db: Db,
  id: string,
  input: CompanyUpdateData,
  userId: string,
): Promise<Company> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    const before = await lockCompanyForChange(trx, id, version);
    await trx
      .updateTable("companies")
      .set({
        ...companyColumns(fields),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute()
      .catch(mapUniqueViolation);
    const after = await findCompany(trx, id);
    const changes = changedFields(COMPANY_FIELDS, before, after);
    if (changes.length > 0) {
      await recordChange(trx, { record: { companyId: id }, kind: "edited", userId, changes });
    }
    return after;
  });
}

/**
 * Archives the company and every active Contact person working there, atomically. Each of them
 * gets an entry in their own History that points to the Company's.
 */
export async function archiveCompany(
  db: Db,
  id: string,
  version: number,
  userId: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockCompanyForChange(trx, id, version);
    await trx
      .updateTable("companies")
      .set({ archived_at: sql`now()`, version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute();
    const alongWith = await trx
      .updateTable("contact_persons")
      .set({
        archived_at: sql`now()`,
        archived_along_with_company: true,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("company_id", "=", id)
      .where("archived_at", "is", null)
      .returning("id")
      .execute();

    const entryId = await recordChange(trx, {
      record: { companyId: id },
      kind: "archived",
      userId,
      changes: [],
    });
    for (const contactPerson of alongWith) {
      await recordChange(trx, {
        record: { contactPersonId: contactPerson.id },
        kind: "archived",
        userId,
        changes: [],
        cascadedFrom: entryId,
      });
    }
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

/**
 * Locks an active Contact person row for a change and returns it as it is now: 404 if there is no
 * such active Contact person, 409 if it is no longer at the version the client loaded.
 */
async function lockContactPersonForChange(
  trx: Transaction<Database>,
  id: string,
  version: number,
): Promise<ContactPerson> {
  const row = await trx
    .selectFrom("contact_persons")
    .selectAll()
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw notFound("The Contact person");
  if (row.version !== version) throw staleVersion();
  return toContactPerson(row);
}

export async function createContactPerson(
  db: Db,
  companyId: string,
  input: ContactPersonCreateData,
  userId: string,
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
    const contactPerson = toContactPerson(row);
    await recordChange(trx, {
      record: { contactPersonId: contactPerson.id },
      kind: "created",
      userId,
      changes: changedFields(CONTACT_PERSON_FIELDS, null, contactPerson),
    });
    return contactPerson;
  });
}

/** Edits a Contact person; a new `companyId` moves them, and History records it as a move. */
export async function updateContactPerson(
  db: Db,
  id: string,
  input: ContactPersonUpdateData,
  userId: string,
): Promise<ContactPerson> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    if (fields.companyId !== undefined) await lockActiveCompany(trx, fields.companyId);
    const before = await lockContactPersonForChange(trx, id, version);
    const row = await trx
      .updateTable("contact_persons")
      .set({
        ...contactPersonColumns(fields),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
    const after = toContactPerson(row);
    const changes = changedFields(CONTACT_PERSON_FIELDS, before, after);
    if (changes.length > 0) {
      await recordChange(trx, {
        record: { contactPersonId: id },
        kind: before.companyId === after.companyId ? "edited" : "moved",
        userId,
        changes,
      });
    }
    return after;
  });
}

/** Archives a Contact person on their own (not along with their Company). */
export async function archiveContactPerson(
  db: Db,
  id: string,
  version: number,
  userId: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockContactPersonForChange(trx, id, version);
    await trx
      .updateTable("contact_persons")
      .set({
        archived_at: sql`now()`,
        archived_along_with_company: false,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
    await recordChange(trx, {
      record: { contactPersonId: id },
      kind: "archived",
      userId,
      changes: [],
    });
  });
}

/** A Contact person's History. An archived one's only for someone who may see archived records. */
export function contactPersonHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  includeArchived: boolean,
): Promise<HistoryPage> {
  return recordHistory(db, "contact_persons", id, query, includeArchived);
}

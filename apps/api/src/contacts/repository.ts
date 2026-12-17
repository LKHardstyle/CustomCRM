import type {
  ArchiveData,
  ArchivedCompany,
  ArchivedContactPerson,
  Company,
  CompanyCreateData,
  CompanyListQueryData,
  CompanyRestoreData,
  CompanyUpdateData,
  ContactPerson,
  ContactPersonCreateData,
  ContactPersonRestoreData,
  ContactPersonUpdateData,
  HistoryPage,
  HistoryQueryData,
  ListQueryData,
} from "@customcrm/shared";
import { RELATIONSHIP_FILTER_NONE } from "@customcrm/shared";
import { sql, type Selectable, type Transaction } from "kysely";
import type { Actor } from "../auth/actor.ts";
import type { CompaniesTable, Database, Db, ContactPersonsTable } from "../db/database.ts";
import {
  changedFields,
  readHistory,
  recordCascade,
  recordChange,
  type HistoryRecord,
} from "../history/history.ts";
import {
  duplicate,
  invalidRequest,
  notArchived,
  notFound,
  ownerOrAdminRequired,
  restoreClash,
  staleVersion,
} from "../http/errors.ts";
import {
  archiveFollowUpsAlongWithCompany,
  restoreFollowUpsAlongWithCompany,
} from "../follow-ups/repository.ts";
import {
  archiveContractsAlongWithCompany,
  restoreContractsAlongWithCompany,
} from "../contracts/repository.ts";
import { archiveDealsAlongWithCompany, restoreDealsAlongWithCompany } from "../deals/repository.ts";
import { archiveAlongWithCompany, restoreAlongWithCompany } from "../interactions/repository.ts";
import {
  changeOwners,
  checkFirstOwners,
  hasAdminPowers,
  ownersOf,
  requireAdminPowers,
  readerHasAdminPowersAt,
} from "./owners.ts";
import { changeRelationships, withRelationships } from "./relationships.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

export interface Page<T> {
  items: T[];
  total: number;
}

type ListOptions = ListQueryData;

/** Escapes LIKE wildcards so user input is matched literally. */
export function likePattern(search: string): string {
  return `%${search.replaceAll(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ---------- Mapping ----------

type CompanyRow = Selectable<CompaniesTable> & {
  contact_person_count: number;
  owners: Company["owners"];
  relationships: Company["relationships"];
  relationshipsSetByHand: Company["relationshipsSetByHand"];
};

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
    owners: row.owners,
    relationships: row.relationships,
    relationshipsSetByHand: row.relationshipsSetByHand,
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

/**
 * Companies as the API shows them: the rows `companyQuery` read, each with its Owners and
 * Relationships.
 */
async function asCompanies(
  db: Db | Transaction<Database>,
  rows: readonly (Selectable<CompaniesTable> & { contact_person_count: number | null })[],
): Promise<Company[]> {
  const ids = rows.map((row) => row.id);
  const [owners, related] = await Promise.all([ownersOf(db, ids), withRelationships(db, rows)]);
  return related.map((row) =>
    toCompany({
      ...row,
      contact_person_count: row.contact_person_count ?? 0,
      owners: owners.get(row.id) ?? [],
    }),
  );
}

async function findCompany(db: Db | Transaction<Database>, id: string): Promise<Company> {
  const row = await companyQuery(db).where("c.id", "=", id).executeTakeFirst();
  if (row === undefined) throw notFound("The company");
  const [company] = await asCompanies(db, [row]);
  if (company === undefined) throw new Error("The company could not be read back");
  return company;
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

export async function listCompanies(db: Db, options: CompanyListQueryData): Promise<Page<Company>> {
  let query = companyQuery(db);
  if (options.relationship !== undefined) {
    // Any of the chosen: a Company with one of the chosen Relationships, or with none at all.
    const chosen = options.relationship.filter((value) => value !== RELATIONSHIP_FILTER_NONE);
    const orNone = options.relationship.includes(RELATIONSHIP_FILTER_NONE);
    query = query.where((eb) => {
      const relationshipsOfC = eb
        .selectFrom("company_relationships as cr")
        .whereRef("cr.company_id", "=", "c.id")
        .select(sql.lit(1).as("one"));
      return eb.or([
        ...(chosen.length > 0
          ? [eb.exists(relationshipsOfC.where("cr.relationship", "in", chosen))]
          : []),
        ...(orNone ? [eb.not(eb.exists(relationshipsOfC))] : []),
      ]);
    });
  }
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

  return { items: await asCompanies(db, rows), total: count.total };
}

export function getCompany(db: Db, id: string): Promise<Company> {
  return findCompany(db, id);
}

/**
 * A record's History: 404 (`what`) if there is no such record (`row` is undefined), or if it is
 * archived and the reader has no Admin's powers at its Company (ADR 0006).
 */
async function readableHistory(
  db: Db,
  row: { company_id: string; archived_at: Date | null } | undefined,
  what: string,
  record: HistoryRecord,
  query: HistoryQueryData,
  reader: Actor,
): Promise<HistoryPage> {
  if (
    row === undefined ||
    (row.archived_at !== null && !(await hasAdminPowers(db, row.company_id, reader)))
  ) {
    throw notFound(what);
  }
  return readHistory(db, record, query);
}

/** A Company's History. An archived Company's only for an Admin or one of its Owners. */
export async function companyHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  reader: Actor,
): Promise<HistoryPage> {
  const row = await db
    .selectFrom("companies")
    .select(["id as company_id", "archived_at"])
    .where("id", "=", id)
    .executeTakeFirst();
  return readableHistory(db, row, "The company", { companyId: id }, query, reader);
}

export async function createCompany(
  db: Db,
  input: CompanyCreateData,
  actor: Actor,
): Promise<Company> {
  const { name, ownerIds = [], relationships = [], ...rest } = input;
  return db.transaction().execute(async (trx) => {
    // Checked first, so a Member naming themselves is refused (403) before a duplicate name (409).
    const owners = await checkFirstOwners(trx, ownerIds, actor);
    const row = await trx
      .insertInto("companies")
      .values({ ...companyColumns(rest), name })
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
    await owners.addTo(row.id);
    const relationshipChanges = await changeRelationships(trx, row.id, relationships);
    const company = await findCompany(trx, row.id);
    await recordChange(trx, {
      record: { companyId: company.id },
      kind: "created",
      userId: actor.id,
      changes: [
        ...changedFields(COMPANY_FIELDS, null, company),
        ...owners.changes,
        ...relationshipChanges,
      ],
    });
    return company;
  });
}

/** Locks an active company row for a change and returns its version: 404 if there is none. */
async function lockActiveCompanyForUpdate(trx: Transaction<Database>, id: string): Promise<number> {
  const row = await trx
    .selectFrom("companies")
    .select("version")
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw notFound("The company");
  return row.version;
}

/**
 * Locks an active company row for an edit, which any User may make, and returns it as it is now:
 * 404 if there is no such active company, 409 if it is no longer at the version the client loaded.
 */
async function lockCompanyForEdit(
  trx: Transaction<Database>,
  id: string,
  version: number,
): Promise<Company> {
  if ((await lockActiveCompanyForUpdate(trx, id)) !== version) throw staleVersion();
  return findCompany(trx, id);
}

/**
 * Locks an active company row for archiving: 404 if there is no such active company, 403 if the
 * actor has no Admin's powers at it, 409 if it is no longer at the version the client loaded.
 */
async function lockCompanyForArchive(
  trx: Transaction<Database>,
  id: string,
  version: number,
  actor: Actor,
): Promise<void> {
  const current = await lockActiveCompanyForUpdate(trx, id);
  await requireAdminPowers(trx, [id], actor);
  if (current !== version) throw staleVersion();
}

export async function updateCompany(
  db: Db,
  id: string,
  input: CompanyUpdateData,
  actor: Actor,
): Promise<Company> {
  const { version, ownerIds, relationships, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    const before = await lockCompanyForEdit(trx, id, version);
    const ownerChanges = ownerIds === undefined ? [] : await changeOwners(trx, id, ownerIds, actor);
    const relationshipChanges =
      relationships === undefined ? [] : await changeRelationships(trx, id, relationships);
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
    const changes = [
      ...changedFields(COMPANY_FIELDS, before, after),
      ...ownerChanges,
      ...relationshipChanges,
    ];
    if (changes.length > 0) {
      await recordChange(trx, {
        record: { companyId: id },
        kind: "edited",
        userId: actor.id,
        changes,
      });
    }
    return after;
  });
}

/**
 * Archives the company, every active Contact person working there and its active Interactions,
 * Follow-ups, Deals and Contracts, atomically. Its Relationships don't change. Each of them gets an entry in their own History that points to the
 * Company's.
 */
export async function archiveCompany(
  db: Db,
  id: string,
  { version, note }: ArchiveData,
  actor: Actor,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockCompanyForArchive(trx, id, version, actor);
    await trx
      .updateTable("companies")
      .set({ archived_at: sql`now()`, version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute();
    const archivedIds = await trx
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
      userId: actor.id,
      changes: [],
      note,
    });
    const cascade = { trx, companyId: id, entryId, userId: actor.id };
    await recordCascade(
      cascade,
      "archived",
      archivedIds.map(({ id: contactPersonId }) => ({ contactPersonId })),
    );
    await archiveAlongWithCompany(cascade);
    await archiveFollowUpsAlongWithCompany(cascade);
    // Deals and Contracts archived along with it still count, so its Relationships stay.
    await archiveDealsAlongWithCompany(cascade);
    await archiveContractsAlongWithCompany(cascade);
  });
}

/**
 * Locks an archived company row for a restore and returns it: 404 if there is no such archived
 * company, 403 if the actor has no Admin's powers at it, 409 if it is no longer at the version the
 * client loaded.
 */
async function lockArchivedCompany(
  trx: Transaction<Database>,
  id: string,
  version: number,
  actor: Actor,
): Promise<Selectable<CompaniesTable>> {
  const row = await trx
    .selectFrom("companies")
    .selectAll()
    .where("id", "=", id)
    .where("archived_at", "is not", null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw notArchived("The archived company");
  await requireAdminPowers(trx, [id], actor);
  if (row.version !== version) throw staleVersion();
  return row;
}

/** An active Contact person whose email address one of these archived Contact persons has. */
interface EmailClash {
  restoring: { firstName: string; lastName: string; email: string };
  active: { id: string; name: string; companyName: string };
}

/** The first archived Contact person among `ids` whose email address an active one uses. */
async function findEmailClash(
  trx: Transaction<Database>,
  ids: readonly string[],
): Promise<EmailClash | undefined> {
  if (ids.length === 0) return undefined;
  const row = await trx
    .selectFrom("contact_persons as r")
    .innerJoin("contact_persons as a", (join) =>
      join
        .onRef("a.email", "=", "r.email")
        .onRef("a.id", "<>", "r.id")
        .on("a.archived_at", "is", null),
    )
    .innerJoin("companies as c", "c.id", "a.company_id")
    .select([
      "r.first_name",
      "r.last_name",
      "r.email",
      "a.id",
      "a.first_name as active_first_name",
      "a.last_name as active_last_name",
      "c.name as company_name",
    ])
    .where("r.id", "in", ids)
    .orderBy(sql`lower(r.last_name)`)
    .orderBy(sql`lower(r.first_name)`)
    .orderBy("r.id")
    .limit(1)
    .executeTakeFirst();
  if (row === undefined || row.email === null) return undefined;
  return {
    restoring: { firstName: row.first_name, lastName: row.last_name, email: row.email },
    active: {
      id: row.id,
      name: `${row.active_first_name} ${row.active_last_name}`,
      companyName: row.company_name,
    },
  };
}

/** An active company with this name (compared as the unique index compares it), if any. */
function findActiveCompanyNamed(trx: Transaction<Database>, name: string) {
  return trx
    .selectFrom("companies")
    .select(["id", "name"])
    .where(sql<string>`lower(name)`, "=", name.toLowerCase())
    .where("archived_at", "is", null)
    .executeTakeFirst();
}

/**
 * Restores an archived company and the Contact persons, Interactions, Follow-ups, Deals and
 * Contracts archived along with it, atomically: all of them or, if any clashes with an active record, none. Those archived on their
 * own stay archived.
 */
export async function restoreCompany(
  db: Db,
  id: string,
  { version, note }: CompanyRestoreData,
  actor: Actor,
): Promise<Company> {
  return db.transaction().execute(async (trx) => {
    const company = await lockArchivedCompany(trx, id, version, actor);
    const namesake = await findActiveCompanyNamed(trx, company.name);
    if (namesake !== undefined) {
      throw restoreClash(
        { record: "company", id: namesake.id, name: namesake.name },
        `An active company is already called "${namesake.name}". Rename or archive it, then restore this one.`,
      );
    }

    const alongWithIds = (
      await trx
        .selectFrom("contact_persons")
        .select("id")
        .where("company_id", "=", id)
        .where("archived_along_with_company", "=", true)
        .forUpdate()
        .execute()
    ).map((row) => row.id);
    const clash = await findEmailClash(trx, alongWithIds);
    if (clash !== undefined) {
      const { restoring, active } = clash;
      throw restoreClash(
        { record: "contact-person", id: active.id, name: active.name },
        `${restoring.firstName} ${restoring.lastName}, archived along with this company, has the ` +
          `email address ${restoring.email}, which ${active.name} at ${active.companyName} ` +
          `already uses. Change or archive theirs, then restore this company.`,
      );
    }

    await trx
      .updateTable("companies")
      .set({ archived_at: null, version: sql`version + 1`, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute()
      .catch(mapUniqueViolation);
    if (alongWithIds.length > 0) {
      await trx
        .updateTable("contact_persons")
        .set({
          archived_at: null,
          archived_along_with_company: null,
          version: sql`version + 1`,
          updated_at: sql`now()`,
        })
        .where("id", "in", alongWithIds)
        .execute()
        .catch(mapUniqueViolation);
    }

    const entryId = await recordChange(trx, {
      record: { companyId: id },
      kind: "restored",
      userId: actor.id,
      changes: [],
      note,
    });
    const cascade = { trx, companyId: id, entryId, userId: actor.id };
    await recordCascade(
      cascade,
      "restored",
      alongWithIds.map((contactPersonId) => ({ contactPersonId })),
    );
    await restoreAlongWithCompany(cascade);
    await restoreFollowUpsAlongWithCompany(cascade);
    await restoreDealsAlongWithCompany(cascade);
    await restoreContractsAlongWithCompany(cascade);
    return findCompany(trx, id);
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

/** Locks an active Contact person row for a change and returns it: 404 if there is none. */
async function lockActiveContactPersonForUpdate(
  trx: Transaction<Database>,
  id: string,
): Promise<Selectable<ContactPersonsTable>> {
  const row = await trx
    .selectFrom("contact_persons")
    .selectAll()
    .where("id", "=", id)
    .where("archived_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw notFound("The Contact person");
  return row;
}

/**
 * Locks an active Contact person row for an edit, which any User may make, and returns it as it is
 * now: 404 if there is no such active Contact person, 409 if it is no longer at the version the
 * client loaded.
 */
async function lockContactPersonForEdit(
  trx: Transaction<Database>,
  id: string,
  version: number,
): Promise<ContactPerson> {
  const row = await lockActiveContactPersonForUpdate(trx, id);
  if (row.version !== version) throw staleVersion();
  return toContactPerson(row);
}

/**
 * Locks an active Contact person row for archiving: 404 if there is no such active Contact person,
 * 403 if the actor has no Admin's powers at their Company, 409 if it is no longer at the version
 * the client loaded.
 */
async function lockContactPersonForArchive(
  trx: Transaction<Database>,
  id: string,
  version: number,
  actor: Actor,
): Promise<void> {
  const row = await lockActiveContactPersonForUpdate(trx, id);
  // Locked, so the Contact person can't move to another Company until the change is made.
  await requireAdminPowers(trx, [row.company_id], actor);
  if (row.version !== version) throw staleVersion();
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
    const before = await lockContactPersonForEdit(trx, id, version);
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
  { version, note }: ArchiveData,
  actor: Actor,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockContactPersonForArchive(trx, id, version, actor);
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
      userId: actor.id,
      changes: [],
      note,
    });
  });
}

// ---------- Archived records ----------

/** Archived Companies, most recently archived first: those the reader has an Admin's powers at. */
export async function listArchivedCompanies(
  db: Db,
  options: ListOptions,
  reader: Actor,
): Promise<Page<ArchivedCompany>> {
  let query = db
    .selectFrom("companies as c")
    .where("c.archived_at", "is not", null)
    .where((eb) => readerHasAdminPowersAt(db, reader, eb.ref("c.id")));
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
      .select(["c.id", "c.name", "c.city", "c.archived_at", "c.version"])
      .select((eb) =>
        eb
          .selectFrom("contact_persons as cp")
          .whereRef("cp.company_id", "=", "c.id")
          .where("cp.archived_along_with_company", "=", true)
          .select(sql<number>`count(*)::int`.as("n"))
          .as("along_with"),
      )
      .orderBy("c.archived_at", "desc")
      .orderBy("c.id")
      .limit(options.limit)
      .offset(options.offset)
      .execute()
      // Each page's Relationships load while the total is still being counted.
      .then((page) => withRelationships(db, page)),
    query.select(sql<number>`count(*)::int`.as("total")).executeTakeFirstOrThrow(),
  ]);

  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      city: row.city,
      archivedAt: archivedAt(row.archived_at),
      contactPersonsAlongWith: row.along_with ?? 0,
      relationships: row.relationships,
      version: row.version,
    })),
    total: count.total,
  };
}

/**
 * Archived Contact persons, most recently archived first, with their Company: those of Companies
 * the reader has an Admin's powers at.
 */
export async function listArchivedContactPersons(
  db: Db,
  options: ListOptions,
  reader: Actor,
): Promise<Page<ArchivedContactPerson>> {
  let query = db
    .selectFrom("contact_persons as cp")
    .innerJoin("companies as c", "c.id", "cp.company_id")
    .where("cp.archived_at", "is not", null)
    .where((eb) => readerHasAdminPowersAt(db, reader, eb.ref("cp.company_id")));
  if (options.search !== undefined && options.search !== "") {
    const pattern = likePattern(options.search);
    query = query.where((eb) =>
      eb.or([
        eb("cp.first_name", "ilike", pattern),
        eb("cp.last_name", "ilike", pattern),
        eb(sql<string>`cp.first_name || ' ' || cp.last_name`, "ilike", pattern),
        eb("cp.email", "ilike", pattern),
        eb("cp.job_title", "ilike", pattern),
        eb("c.name", "ilike", pattern),
      ]),
    );
  }

  const [rows, count] = await Promise.all([
    query
      .select([
        "cp.id",
        "cp.first_name",
        "cp.last_name",
        "cp.email",
        "cp.job_title",
        "cp.archived_at",
        "cp.archived_along_with_company",
        "cp.version",
        "c.id as company_id",
        "c.name as company_name",
        "c.archived_at as company_archived_at",
      ])
      .orderBy("cp.archived_at", "desc")
      .orderBy("cp.id")
      .limit(options.limit)
      .offset(options.offset)
      .execute(),
    query.select(sql<number>`count(*)::int`.as("total")).executeTakeFirstOrThrow(),
  ]);

  return {
    items: rows.map((row) => ({
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      jobTitle: row.job_title,
      archivedAt: archivedAt(row.archived_at),
      archivedAlongWithCompany: row.archived_along_with_company === true,
      company: {
        id: row.company_id,
        name: row.company_name,
        archived: row.company_archived_at !== null,
      },
      version: row.version,
    })),
    total: count.total,
  };
}

/** The archive time of a row the query selected as archived. */
function archivedAt(value: Date | null): string {
  if (value === null) throw new Error("Expected an archived row");
  return value.toISOString();
}

/** An archived Contact person locked for a restore, and the Company they worked at. */
interface Restoring {
  contactPerson: Selectable<ContactPersonsTable>;
  own: { id: string; name: string; archived_at: Date | null };
}

/**
 * Locks an archived Contact person row for a restore, and their Company so it can't be archived
 * or restored at the same moment: 404 if there is no such archived Contact person, 403 if the
 * actor has no Admin's powers at the Company they worked at or, when it is archived, at the one
 * they chose instead, 409 if it is no longer at the version the client loaded.
 *
 * The 403 about the chosen Company comes before saying it is archived or doesn't exist (404, see
 * `restoreTarget`), so a Member learns nothing about a Company they may not act at.
 */
async function lockArchivedContactPerson(
  trx: Transaction<Database>,
  id: string,
  { version, companyId: chosen }: ContactPersonRestoreData,
  actor: Actor,
): Promise<Restoring> {
  const contactPerson = await trx
    .selectFrom("contact_persons")
    .selectAll()
    .where("id", "=", id)
    .where("archived_at", "is not", null)
    .forUpdate()
    .executeTakeFirst();
  if (contactPerson === undefined) throw notArchived("The archived Contact person");
  await requireAdminPowers(trx, [contactPerson.company_id], actor);
  const own = await trx
    .selectFrom("companies")
    .select(["id", "name", "archived_at"])
    .where("id", "=", contactPerson.company_id)
    .forShare()
    .executeTakeFirstOrThrow();
  // Read without a lock, so the chosen Company's row is still locked before its Owner rows, in the
  // order every change takes them. `restoreTarget` checks again once the Company is locked.
  if (
    own.archived_at !== null &&
    chosen !== undefined &&
    !(await hasAdminPowers(trx, chosen, actor))
  ) {
    throw ownerOrAdminRequired();
  }
  if (contactPerson.version !== version) throw staleVersion();
  return { contactPerson, own };
}

/**
 * The active Company to restore a Contact person into: their own if it is active (choosing
 * another is refused with 400), otherwise the one the actor chose (required; 404 if it isn't an
 * active Company). Locks it, like any Company a Contact person is attached to, so it can't be
 * archived at the same moment, and checks the actor's powers there in the same transaction.
 */
async function restoreTarget(
  trx: Transaction<Database>,
  { contactPerson, own }: Restoring,
  chosen: string | undefined,
  actor: Actor,
): Promise<string> {
  const name = `${contactPerson.first_name} ${contactPerson.last_name}`;
  if (own.archived_at === null) {
    if (chosen !== undefined && chosen !== own.id) {
      throw invalidRequest(400, [
        {
          path: "/companyId",
          message: `${own.name} is active, so ${name} is restored there. Restore them first, then move them.`,
        },
      ]);
    }
    return own.id;
  }
  if (chosen === undefined) {
    throw invalidRequest(400, [
      {
        path: "/companyId",
        message: `${own.name} is archived. Choose an active company to restore ${name} into.`,
      },
    ]);
  }
  await lockActiveCompany(trx, chosen);
  await requireAdminPowers(trx, [chosen], actor);
  return chosen;
}

/**
 * Restores an archived Contact person into an active Company (see `restoreTarget`). Restoring into
 * another Company is one change, recorded as one entry that lists the Company as changed. It needs
 * an Admin's powers at both Companies: 403 otherwise.
 */
export async function restoreContactPerson(
  db: Db,
  id: string,
  input: ContactPersonRestoreData,
  actor: Actor,
): Promise<ContactPerson> {
  return db.transaction().execute(async (trx) => {
    const restoring = await lockArchivedContactPerson(trx, id, input, actor);
    const companyId = await restoreTarget(trx, restoring, input.companyId, actor);
    const before = restoring.contactPerson;
    const clash = await findEmailClash(trx, [id]);
    if (clash !== undefined) {
      const { restoring, active } = clash;
      throw restoreClash(
        { record: "contact-person", id: active.id, name: active.name },
        `${active.name} at ${active.companyName} already uses the email address ` +
          `${restoring.email}. Change or archive theirs, then restore this Contact person.`,
      );
    }
    const row = await trx
      .updateTable("contact_persons")
      .set({
        company_id: companyId,
        archived_at: null,
        archived_along_with_company: null,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow()
      .catch(mapUniqueViolation);
    const after = toContactPerson(row);
    await recordChange(trx, {
      record: { contactPersonId: id },
      kind: "restored",
      userId: actor.id,
      changes: changedFields(CONTACT_PERSON_FIELDS, toContactPerson(before), after),
      note: input.note,
    });
    return after;
  });
}

/**
 * A Contact person's History. An archived one's only for an Admin or an Owner of the Company they
 * worked at.
 */
export async function contactPersonHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  reader: Actor,
): Promise<HistoryPage> {
  const row = await db
    .selectFrom("contact_persons")
    .select(["company_id", "archived_at"])
    .where("id", "=", id)
    .executeTakeFirst();
  return readableHistory(db, row, "The Contact person", { contactPersonId: id }, query, reader);
}

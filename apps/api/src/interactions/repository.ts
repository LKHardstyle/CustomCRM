import type {
  ActiveUserList,
  Interaction,
  InteractionCreateData,
  InteractionPage,
  InteractionQueryData,
} from "@customcrm/shared";
import { sql, type Transaction } from "kysely";
import type { Database, Db } from "../db/database.ts";
import { invalidRequest, notFound, type FieldErrors } from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

type FieldError = FieldErrors[number];

/**
 * Logs an Interaction on an active Company: 404 if there is no such active Company, 400 naming
 * every Contact person who is not active or doesn't work there, every User who is not active, and
 * a moment in the future (by `now`, the server's clock).
 *
 * The Company, the Contact persons and the Users are locked until it is logged, so none of them
 * can be archived, moved or Deactivated in between.
 */
export async function logInteraction(
  db: Db,
  companyId: string,
  input: InteractionCreateData,
  loggedBy: string,
  now: Date,
): Promise<Interaction> {
  return db.transaction().execute(async (trx) => {
    const company = await trx
      .selectFrom("companies")
      .select(["id", "name"])
      .where("id", "=", companyId)
      .where("archived_at", "is", null)
      .forShare()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The company");

    const errors = [
      ...(await contactPersonErrors(trx, company, input.contactPersonIds)),
      ...(await userErrors(trx, input.userIds)),
    ];
    if (new Date(input.happenedAt).getTime() > now.getTime()) {
      errors.push({
        path: "/happenedAt",
        message: "An Interaction can't be in the future. Log it once it has happened.",
      });
    }
    if (errors.length > 0) throw invalidRequest(400, errors);

    const { id } = await trx
      .insertInto("interactions")
      .values({
        company_id: companyId,
        kind: input.kind,
        direction: input.direction,
        outcome: input.outcome,
        happened_at: new Date(input.happenedAt),
        summary: input.summary ?? null,
        logged_by: loggedBy,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("interaction_contact_persons")
      .values(
        input.contactPersonIds.map((contactPersonId) => ({
          interaction_id: id,
          contact_person_id: contactPersonId,
        })),
      )
      .execute();
    await trx
      .insertInto("interaction_users")
      .values(input.userIds.map((userId) => ({ interaction_id: id, user_id: userId })))
      .execute();

    const [interaction] = await withParticipants(
      trx,
      await interactionRows(trx).where("i.id", "=", id).execute(),
    );
    if (interaction === undefined) throw new Error("The logged Interaction could not be read back");
    return interaction;
  });
}

/** Locks the Contact persons and names each one who is not active or doesn't work there. */
async function contactPersonErrors(
  trx: Transaction<Database>,
  company: { id: string; name: string },
  ids: readonly string[],
): Promise<FieldError[]> {
  const rows = await trx
    .selectFrom("contact_persons")
    .select(["id", "company_id", "first_name", "last_name", "archived_at"])
    .where("id", "in", ids)
    .forShare()
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id, index): FieldError[] => {
    const path = `/contactPersonIds/${String(index)}`;
    const row = byId.get(id);
    if (row === undefined) return [{ path, message: "There is no such Contact person." }];
    const name = `${row.first_name} ${row.last_name}`;
    if (row.archived_at !== null) return [{ path, message: `${name} has been archived.` }];
    if (row.company_id !== company.id) {
      return [{ path, message: `${name} doesn't work for ${company.name}.` }];
    }
    return [];
  });
}

/** Locks the Users and names each one who is not active. */
async function userErrors(
  trx: Transaction<Database>,
  ids: readonly string[],
): Promise<FieldError[]> {
  const rows = await trx
    .selectFrom("users")
    .select(["id", "display_name", "deactivated_at"])
    .where("id", "in", ids)
    .forShare()
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id, index): FieldError[] => {
    const path = `/userIds/${String(index)}`;
    const row = byId.get(id);
    if (row === undefined) return [{ path, message: "There is no such User." }];
    if (row.deactivated_at !== null) {
      return [{ path, message: `${row.display_name} no longer has access.` }];
    }
    return [];
  });
}

/**
 * A Company's Interactions, newest first: 404 if there is no such active Company. They are the
 * Interactions that took place with it, including those with Contact persons who have since moved
 * on or been archived.
 */
export async function companyInteractions(
  db: Db,
  companyId: string,
  query: InteractionQueryData,
): Promise<InteractionPage> {
  const company = await db
    .selectFrom("companies")
    .select("id")
    .where("id", "=", companyId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (company === undefined) throw notFound("The company");
  return readPage(db, interactionRows(db).where("i.company_id", "=", companyId), query);
}

/**
 * A Contact person's Interactions, newest first: 404 if there is no such active Contact person.
 * Interactions from before a move stay listed, with the Company they took place with, as long as
 * that Company is active.
 */
export async function contactPersonInteractions(
  db: Db,
  contactPersonId: string,
  query: InteractionQueryData,
): Promise<InteractionPage> {
  const contactPerson = await db
    .selectFrom("contact_persons")
    .select("id")
    .where("id", "=", contactPersonId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (contactPerson === undefined) throw notFound("The Contact person");
  return readPage(
    db,
    interactionRows(db).where("i.id", "in", (eb) =>
      eb
        .selectFrom("interaction_contact_persons")
        .select("interaction_id")
        .where("contact_person_id", "=", contactPersonId),
    ),
    query,
  );
}

/** Every active User, by name, to pick the Users who took part in an Interaction. */
export async function listActiveUsers(db: Db): Promise<ActiveUserList> {
  const rows = await db
    .selectFrom("users")
    .select(["id", "display_name"])
    .where("deactivated_at", "is", null)
    .orderBy(sql`lower(display_name)`)
    .orderBy("id")
    .execute();
  return { items: rows.map((row) => ({ id: row.id, displayName: row.display_name })) };
}

// ---------- Reading ----------

/** Interactions of active Companies, with their Company's name. */
function interactionRows(db: Db | Transaction<Database>) {
  return db
    .selectFrom("interactions as i")
    .innerJoin("companies as c", "c.id", "i.company_id")
    .where("c.archived_at", "is", null)
    .select([
      "i.id",
      "i.company_id",
      "c.name as company_name",
      "i.kind",
      "i.direction",
      "i.outcome",
      "i.happened_at",
      "i.summary",
      "i.created_at",
      "i.updated_at",
      "i.version",
    ]);
}

type InteractionRows = ReturnType<typeof interactionRows>;
type InteractionRow = Awaited<ReturnType<InteractionRows["execute"]>>[number];

/** One page of these Interactions, newest first by the moment each happened. */
async function readPage(
  db: Db,
  rows: InteractionRows,
  query: InteractionQueryData,
): Promise<InteractionPage> {
  const [items, count] = await Promise.all([
    rows
      .orderBy("i.happened_at", "desc")
      .orderBy("i.created_at", "desc")
      .orderBy("i.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: await withParticipants(db, items), total: count.total };
}

/** The Interactions of these rows, in the same order, naming their Contact persons and Users. */
async function withParticipants(
  db: Db | Transaction<Database>,
  rows: InteractionRow[],
): Promise<Interaction[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [contactPersons, users] = await Promise.all([
    db
      .selectFrom("interaction_contact_persons as icp")
      .innerJoin("contact_persons as cp", "cp.id", "icp.contact_person_id")
      .select(["icp.interaction_id", "cp.id", "cp.first_name", "cp.last_name", "cp.archived_at"])
      .where("icp.interaction_id", "in", ids)
      .orderBy(sql`lower(cp.last_name)`)
      .orderBy(sql`lower(cp.first_name)`)
      .orderBy("cp.id")
      .execute(),
    db
      .selectFrom("interaction_users as iu")
      .innerJoin("users as u", "u.id", "iu.user_id")
      .select(["iu.interaction_id", "u.id", "u.display_name", "u.deactivated_at"])
      .where("iu.interaction_id", "in", ids)
      .orderBy(sql`lower(u.display_name)`)
      .orderBy("u.id")
      .execute(),
  ]);

  return rows.map((row) => ({
    id: row.id,
    company: { id: row.company_id, name: row.company_name },
    contactPersons: contactPersons
      .filter((cp) => cp.interaction_id === row.id)
      .map((cp) => ({
        id: cp.id,
        firstName: cp.first_name,
        lastName: cp.last_name,
        archived: cp.archived_at !== null,
      })),
    users: users
      .filter((user) => user.interaction_id === row.id)
      .map((user) => ({
        id: user.id,
        displayName: user.display_name,
        deactivated: user.deactivated_at !== null,
      })),
    kind: row.kind,
    direction: row.direction,
    outcome: row.outcome,
    happenedAt: row.happened_at.toISOString(),
    summary: row.summary,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  }));
}

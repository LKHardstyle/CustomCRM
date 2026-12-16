import type {
  ArchivedInteraction,
  ArchivedInteractionPage,
  HistoryChange,
  HistoryPage,
  HistoryQueryData,
  Interaction,
  InteractionArchiveData,
  InteractionCreateData,
  InteractionPage,
  InteractionQueryData,
  InteractionUpdateData,
  UnansweredQueryData,
  UserChoiceList,
} from "@customcrm/shared";
import {
  sql,
  type ExpressionBuilder,
  type ExpressionWrapper,
  type SqlBool,
  type Transaction,
  type UpdateObject,
} from "kysely";
import type { Actor } from "../auth/actor.ts";
import { hasAdminPowers, requireAdminPowers, readerHasAdminPowersAt } from "../contacts/owners.ts";
import type { Database, Db } from "../db/database.ts";
import {
  changedFields,
  readHistory,
  recordCascade,
  recordChange,
  type CompanyCascade,
} from "../history/history.ts";
import {
  companyArchived,
  invalidRequest,
  notAParticipant,
  notArchived,
  notFound,
  staleVersion,
  type FieldErrors,
} from "../http/errors.ts";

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

    await checkInput(trx, company, input, now, NOBODY_NAMED);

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

    const interaction = await findInteraction(trx, id);
    if (interaction === undefined) throw new Error("The logged Interaction could not be read back");
    await recordChange(trx, {
      record: { interactionId: id },
      kind: "created",
      userId: loggedBy,
      changes: interactionChanges(null, interaction),
    });
    return interaction;
  });
}

/**
 * One Interaction: 404 if there is no such Interaction, or if it is archived and the reader has no
 * Admin's powers at its Company (ADR 0006).
 */
export async function getInteraction(db: Db, id: string, reader: Actor): Promise<Interaction> {
  const interaction = await findReadable(db, id, reader);
  if (interaction === undefined) throw notFound("The Interaction");
  return interaction;
}

/** One Interaction, active or, for an Admin or an Owner of its Company, archived. */
async function findReadable(db: Db, id: string, reader: Actor): Promise<Interaction | undefined> {
  const row = await interactionRows(db, "any").where("i.id", "=", id).executeTakeFirst();
  if (row === undefined) return undefined;
  if (row.archived_at !== null && !(await hasAdminPowers(db, row.company_id, reader))) {
    return undefined;
  }
  const [interaction] = await withParticipants(db, [row]);
  return interaction;
}

/**
 * Edits an Interaction of an active Company, everything but its Company: 404 if there is no such
 * Interaction, 403 if `userId` didn't take part in it, 409 if it is no longer at the version the
 * client loaded, and 400 as logging answers, except that people already named on it may stay.
 * An edit that changes nothing writes nothing.
 *
 * The Company, the Interaction and the people it checks are locked until the edit is made.
 */
export async function updateInteraction(
  db: Db,
  id: string,
  input: InteractionUpdateData,
  userId: string,
  now: Date,
): Promise<Interaction> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    // One row at a time, the Company first as logging and archiving lock it: locking both rows
    // in one query and then the Interaction for update deadlocks two edits made at once.
    // An Interaction's Company never changes, so it can be looked up before anything is locked.
    const company = await trx
      .selectFrom("companies")
      .select(["id", "name"])
      .where("id", "=", (eb) =>
        eb.selectFrom("interactions").select("company_id").where("id", "=", id),
      )
      .where("archived_at", "is", null)
      .forShare()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The Interaction");
    const current = await trx
      .selectFrom("interactions")
      .select("version")
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const before = await findInteraction(trx, id);
    if (before === undefined) throw notFound("The Interaction");

    if (!before.users.some((user) => user.id === userId)) throw notAParticipant();
    if (current.version !== version) throw staleVersion();

    const named: Named = {
      contactPersonIds: new Set(before.contactPersons.map((cp) => cp.id)),
      userIds: new Set(before.users.map((user) => user.id)),
    };
    const markErrors: FieldError[] =
      fields.markedAnswered === true &&
      !canBeUnanswered({
        kind: fields.kind ?? before.kind,
        direction: fields.direction ?? before.direction,
        outcome: fields.outcome ?? before.outcome,
      })
        ? [
            {
              path: "/markedAnswered",
              message:
                "Only an outgoing email, or an outgoing call that reached nobody, can be Unanswered.",
            },
          ]
        : [];
    await checkInput(trx, company, fields, now, named, markErrors);
    if (!changesAnything(before, fields, named)) return before;

    await trx
      .updateTable("interactions")
      .set({
        ...(fields.kind === undefined ? {} : { kind: fields.kind }),
        ...(fields.direction === undefined ? {} : { direction: fields.direction }),
        ...(fields.outcome === undefined ? {} : { outcome: fields.outcome }),
        ...(fields.happenedAt === undefined ? {} : { happened_at: new Date(fields.happenedAt) }),
        ...(fields.summary === undefined ? {} : { summary: fields.summary }),
        ...(fields.markedAnswered === undefined ? {} : { marked_answered: fields.markedAnswered }),
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
    if (fields.contactPersonIds !== undefined) {
      await replaceParticipants(trx, "interaction_contact_persons", id, fields.contactPersonIds);
    }
    if (fields.userIds !== undefined) {
      await replaceParticipants(trx, "interaction_users", id, fields.userIds);
    }

    const after = await findInteraction(trx, id);
    if (after === undefined) throw new Error("The edited Interaction could not be read back");
    await recordChange(trx, {
      record: { interactionId: id },
      kind: "edited",
      userId,
      changes: interactionChanges(before, after),
    });
    return after;
  });
}

/** The fields of an Interaction that History lists by value, named as the API names them. */
const INTERACTION_FIELDS = ["kind", "direction", "outcome", "happenedAt", "summary"] as const;

/**
 * What changed between two versions of an Interaction, for its History; `before` is null for one
 * being logged. The Contact persons and Users who were removed or added are listed one by one,
 * by name as it was at the time: a removed one as the old value, an added one as the new.
 */
function interactionChanges(before: Interaction | null, after: Interaction): HistoryChange[] {
  const people = (
    field: "contactPersons" | "users",
    was: readonly { id: string; name: string }[],
    is: readonly { id: string; name: string }[],
  ): HistoryChange[] => {
    const wasIds = new Set(was.map((person) => person.id));
    const isIds = new Set(is.map((person) => person.id));
    return [
      ...was
        .filter((person) => !isIds.has(person.id))
        .map((person) => ({ field, old: person.name, new: null })),
      ...is
        .filter((person) => !wasIds.has(person.id))
        .map((person) => ({ field, old: null, new: person.name })),
    ];
  };
  const contactPersons = (interaction: Interaction | null) =>
    (interaction?.contactPersons ?? []).map((cp) => ({
      id: cp.id,
      name: `${cp.firstName} ${cp.lastName}`,
    }));
  const users = (interaction: Interaction | null) =>
    (interaction?.users ?? []).map((user) => ({ id: user.id, name: user.displayName }));
  return [
    ...changedFields(INTERACTION_FIELDS, before, after),
    // Every Interaction is logged unmarked, so only an edit lists whether it is marked answered.
    ...(before !== null && before.markedAnswered !== after.markedAnswered
      ? [
          {
            field: "markedAnswered",
            old: String(before.markedAnswered),
            new: String(after.markedAnswered),
          },
        ]
      : []),
    ...people("contactPersons", contactPersons(before), contactPersons(after)),
    ...people("users", users(before), users(after)),
  ];
}

/**
 * An Interaction's History, newest first: 404 if there is no such Interaction. Every User reads an
 * active one's; an archived one's only an Admin or an Owner of its Company.
 */
export async function interactionHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  reader: Actor,
): Promise<HistoryPage> {
  if ((await findReadable(db, id, reader)) === undefined) {
    throw notFound("The Interaction");
  }
  return readHistory(db, { interactionId: id }, query);
}

/**
 * Archives an active Interaction on its own: 404 if there is no such active Interaction, 403 if
 * the actor has no Admin's powers at its Company, 409 if it is no longer at the version the client
 * loaded. Its Company is locked first, as an edit locks it, so the Company can't be archived at
 * the same moment.
 */
export async function archiveInteraction(
  db: Db,
  id: string,
  { version, note }: InteractionArchiveData,
  actor: Actor,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const interaction = await trx
      .selectFrom("interactions")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    // No such Interaction, an archived one, or one of an archived Company (archived along with it).
    if (company?.archived_at !== null || interaction === undefined) {
      throw notFound("The Interaction");
    }
    await requireAdminPowers(trx, [company.id], actor);
    if (interaction.version !== version) throw staleVersion();

    await trx
      .updateTable("interactions")
      .set(archived("on its own"))
      .where("id", "=", id)
      .execute();
    await recordChange(trx, {
      record: { interactionId: id },
      kind: "archived",
      userId: actor.id,
      changes: [],
      note,
    });
  });
}

/**
 * Restores an archived Interaction: 404 if there is no such archived Interaction, 403 if the actor
 * has no Admin's powers at its Company, 409 (`company-archived`) while its Company is archived,
 * whatever the version, and 409 if it is no longer at the version the client loaded. Restoring the
 * Company restores those archived along with it.
 */
export async function restoreInteraction(
  db: Db,
  id: string,
  { version, note }: InteractionArchiveData,
  actor: Actor,
): Promise<Interaction> {
  return db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const interaction = await trx
      .selectFrom("interactions")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is not", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined || interaction === undefined) {
      throw notArchived("The archived Interaction");
    }
    await requireAdminPowers(trx, [company.id], actor);
    // Reloading wouldn't help while its Company is archived, so that is said first.
    if (company.archived_at !== null) throw companyArchived(company.name, "Interaction");
    if (interaction.version !== version) throw staleVersion();

    await trx.updateTable("interactions").set(RESTORED).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { interactionId: id },
      kind: "restored",
      userId: actor.id,
      changes: [],
      note,
    });
    const restored = await findInteraction(trx, id);
    if (restored === undefined) throw new Error("The restored Interaction could not be read back");
    return restored;
  });
}

/**
 * Locks the Company of an Interaction, active or archived, so that it can't be archived or
 * restored until the Interaction's change is made; undefined if there is no such Interaction.
 * Interactions are locked after their Company, as logging, editing and archiving do.
 */
function lockCompanyOf(trx: Transaction<Database>, interactionId: string) {
  return trx
    .selectFrom("companies")
    .select(["id", "name", "archived_at"])
    .where("id", "=", (eb) =>
      eb.selectFrom("interactions").select("company_id").where("id", "=", interactionId),
    )
    .forShare()
    .executeTakeFirst();
}

/** What archiving sets on an Interaction: archived on its own, or along with its Company. */
function archived(
  how: "on its own" | "along with its Company",
): UpdateObject<Database, "interactions"> {
  return {
    archived_at: sql`now()`,
    archived_along_with_company: how === "along with its Company",
    version: sql`version + 1`,
    updated_at: sql`now()`,
  };
}

/** What restoring sets on an Interaction. */
const RESTORED: UpdateObject<Database, "interactions"> = {
  archived_at: null,
  archived_along_with_company: null,
  version: sql`version + 1`,
  updated_at: sql`now()`,
};

/**
 * Archives the active Interactions of a Company being archived, each with an entry in its own
 * History that points to the Company's. The caller has locked the Company.
 */
export async function archiveAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const archivedIds = await cascade.trx
    .updateTable("interactions")
    .set(archived("along with its Company"))
    .where("company_id", "=", cascade.companyId)
    .where("archived_at", "is", null)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "archived",
    archivedIds.map(({ id }) => ({ interactionId: id })),
  );
}

/**
 * Restores the Interactions archived along with a Company being restored, each with an entry in
 * its own History that points to the Company's. Those archived on their own stay archived. The
 * caller has locked the Company.
 */
export async function restoreAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const restoredIds = await cascade.trx
    .updateTable("interactions")
    .set(RESTORED)
    .where("company_id", "=", cascade.companyId)
    .where("archived_along_with_company", "=", true)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "restored",
    restoredIds.map(({ id }) => ({ interactionId: id })),
  );
}

/**
 * The archived Interactions, most recently archived first, with whether each was archived along
 * with its Company and whether that Company is archived. For the Archived view: those of the
 * Companies the reader has an Admin's powers at.
 */
export async function listArchivedInteractions(
  db: Db,
  query: InteractionQueryData,
  reader: Actor,
): Promise<ArchivedInteractionPage> {
  const rows = interactionRows(db, "archived").where((eb) =>
    readerHasAdminPowersAt(db, reader, eb.ref("i.company_id")),
  );
  const [page, count] = await Promise.all([
    rows
      .orderBy("i.archived_at", "desc")
      .orderBy("i.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  const interactions = await withParticipants(db, page);
  return {
    items: page.map((row, index): ArchivedInteraction => {
      const interaction = interactions[index];
      if (interaction === undefined || row.archived_at === null) {
        throw new Error("Expected an archived Interaction");
      }
      return {
        ...interaction,
        company: { ...interaction.company, archived: row.company_archived_at !== null },
        archivedAt: row.archived_at.toISOString(),
        archivedAlongWithCompany: row.archived_along_with_company === true,
      };
    }),
    total: count.total,
  };
}

/** Whether an edit changes anything of the Interaction. */
function changesAnything(
  before: Interaction,
  fields: Omit<InteractionUpdateData, "version">,
  named: Named,
): boolean {
  const differs = <T>(value: T | undefined, current: T): boolean =>
    value !== undefined && value !== current;
  const sameIds = (ids: readonly string[] | undefined, current: ReadonlySet<string>): boolean =>
    ids === undefined || (ids.length === current.size && ids.every((id) => current.has(id)));
  return (
    differs(fields.kind, before.kind) ||
    differs(fields.direction, before.direction) ||
    differs(fields.outcome, before.outcome) ||
    differs(fields.summary, before.summary) ||
    differs(fields.markedAnswered, before.markedAnswered) ||
    (fields.happenedAt !== undefined &&
      new Date(fields.happenedAt).getTime() !== new Date(before.happenedAt).getTime()) ||
    !sameIds(fields.contactPersonIds, named.contactPersonIds) ||
    !sameIds(fields.userIds, named.userIds)
  );
}

/** Names exactly these people on the Interaction, keeping those who stay. */
async function replaceParticipants(
  trx: Transaction<Database>,
  table: "interaction_contact_persons" | "interaction_users",
  interactionId: string,
  ids: readonly string[],
): Promise<void> {
  const column = table === "interaction_users" ? "user_id" : "contact_person_id";
  await trx
    .deleteFrom(table)
    .where("interaction_id", "=", interactionId)
    .where(column, "not in", ids)
    .execute();
  await trx
    .insertInto(table)
    .values(
      ids.map((id) =>
        table === "interaction_users"
          ? { interaction_id: interactionId, user_id: id }
          : { interaction_id: interactionId, contact_person_id: id },
      ),
    )
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/** The people already named on an Interaction, who may stay on it whatever became of them. */
interface Named {
  contactPersonIds: ReadonlySet<string>;
  userIds: ReadonlySet<string>;
}

const NOBODY_NAMED: Named = { contactPersonIds: new Set(), userIds: new Set() };

/**
 * Checks what is given of an Interaction being logged or edited, and answers 400 naming every
 * problem: Contact persons who are not active or don't work for the Company, Users who are not
 * active, and a moment in the future (by `now`, the server's clock). People in `named` are
 * already on the Interaction and may stay. `otherErrors`, found by the caller, are named along
 * with them. Locks the people it checks.
 */
async function checkInput(
  trx: Transaction<Database>,
  company: { id: string; name: string },
  input: {
    contactPersonIds?: readonly string[] | undefined;
    userIds?: readonly string[] | undefined;
    happenedAt?: string | undefined;
  },
  now: Date,
  named: Named,
  otherErrors: readonly FieldError[] = [],
): Promise<void> {
  const errors = [
    ...otherErrors,
    ...(input.contactPersonIds === undefined
      ? []
      : await contactPersonErrors(trx, company, input.contactPersonIds, named.contactPersonIds)),
    ...(input.userIds === undefined ? [] : await userErrors(trx, input.userIds, named.userIds)),
  ];
  if (input.happenedAt !== undefined && new Date(input.happenedAt).getTime() > now.getTime()) {
    errors.push({
      path: "/happenedAt",
      message: "An Interaction can't be in the future. Log it once it has happened.",
    });
  }
  if (errors.length > 0) throw invalidRequest(400, errors);
}

/**
 * Locks the Contact persons and names each one who is not active or doesn't work there, unless
 * they are among `named`.
 */
async function contactPersonErrors(
  trx: Transaction<Database>,
  company: { id: string; name: string },
  ids: readonly string[],
  named: ReadonlySet<string>,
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
    if (named.has(id)) return [];
    const name = `${row.first_name} ${row.last_name}`;
    if (row.archived_at !== null) return [{ path, message: `${name} has been archived.` }];
    if (row.company_id !== company.id) {
      return [{ path, message: `${name} doesn't work for ${company.name}.` }];
    }
    return [];
  });
}

/** Locks the Users and names each one who is not active, unless they are among `named`. */
async function userErrors(
  trx: Transaction<Database>,
  ids: readonly string[],
  named: ReadonlySet<string>,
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
    if (row.deactivated_at !== null && !named.has(id)) {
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

/**
 * The Interactions a User took part in, at any active Company, newest first: 404 if there is no
 * such User. A Deactivated User's are listed too.
 */
export async function userInteractions(
  db: Db,
  userId: string,
  query: InteractionQueryData,
): Promise<InteractionPage> {
  const user = await db
    .selectFrom("users")
    .select("id")
    .where("id", "=", userId)
    .executeTakeFirst();
  if (user === undefined) throw notFound("The User");
  return readPage(
    db,
    interactionRows(db).where("i.id", "in", (eb) =>
      eb.selectFrom("interaction_users").select("interaction_id").where("user_id", "=", userId),
    ),
    query,
  );
}

/**
 * The Unanswered Interactions, at any active Company, oldest first, so the longest waiting comes
 * first: everyone's, or with `userId` those that User took part in (404 if there is no such User).
 */
export async function unansweredInteractions(
  db: Db,
  query: UnansweredQueryData,
): Promise<InteractionPage> {
  const { userId } = query;
  let rows = interactionRows(db).where(isUnanswered);
  if (userId !== undefined) {
    const user = await db
      .selectFrom("users")
      .select("id")
      .where("id", "=", userId)
      .executeTakeFirst();
    if (user === undefined) throw notFound("The User");
    rows = rows.where("i.id", "in", (eb) =>
      eb.selectFrom("interaction_users").select("interaction_id").where("user_id", "=", userId),
    );
  }
  return readPage(db, rows, query, "oldest");
}

/**
 * Users by name, to choose from: the active ones, who can take part in an Interaction, or with
 * `includeDeactivated` everyone, such as to read a Deactivated User's Interactions.
 */
export async function listUsers(
  db: Db,
  { includeDeactivated }: { includeDeactivated: boolean },
): Promise<UserChoiceList> {
  let query = db
    .selectFrom("users")
    .select(["id", "display_name", "deactivated_at"])
    .orderBy(sql`lower(display_name)`)
    .orderBy("id");
  if (!includeDeactivated) query = query.where("deactivated_at", "is", null);
  const rows = await query.execute();
  return {
    items: rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      deactivated: row.deactivated_at !== null,
    })),
  };
}

// ---------- Reading ----------

/**
 * Which Interactions a read sees: the active ones, the archived ones, or any. Only an Admin, or an
 * Owner of their Company, reads archived ones.
 */
type Visible = "active" | "archived" | "any";

/** Interactions, with their Company's name and whether each is Unanswered. */
function interactionRows(db: Db | Transaction<Database>, visible: Visible = "active") {
  const rows = db
    .selectFrom("interactions as i")
    .innerJoin("companies as c", "c.id", "i.company_id")
    .select((eb) => [
      "i.id",
      "i.company_id",
      "c.name as company_name",
      "i.kind",
      "i.direction",
      "i.outcome",
      "i.happened_at",
      "i.summary",
      "i.marked_answered",
      "i.created_at",
      "i.updated_at",
      "i.version",
      "i.archived_at",
      "i.archived_along_with_company",
      "c.archived_at as company_archived_at",
      // Postgres answers a boolean, never the 0 or 1 that SqlBool allows for other databases.
      isUnanswered(eb).$castTo<boolean>().as("unanswered"),
    ]);
  // Archiving a Company archives its Interactions, so an active one's Company is active too.
  if (visible === "active") return rows.where("i.archived_at", "is", null);
  if (visible === "archived") return rows.where("i.archived_at", "is not", null);
  return rows;
}

/**
 * Whether an Interaction with these facts can be Unanswered, and so be marked answered: an outgoing
 * Email, or an outgoing Call that reached nobody. `isUnanswered` says the same in SQL; a test in
 * `unanswered.test.ts` ties the two together.
 */
function canBeUnanswered(facts: Pick<Interaction, "kind" | "direction" | "outcome">): boolean {
  return (
    facts.direction === "outgoing" &&
    (facts.kind === "email" || (facts.kind === "call" && facts.outcome === "not-reached"))
  );
}

/** A query with the Interactions table as `i`. */
type WithInteraction = Database & { i: Database["interactions"] };

/**
 * Whether the Interaction `i` is Unanswered (see GLOSSARY.md), worked out from the current facts
 * on every read; the only place that says so. It is an active, outgoing Email, or an outgoing Call
 * that reached nobody, not marked answered by hand, and no later incoming, reached, active
 * Interaction of any kind, at any Company, involves any of the Contact persons it was aimed at.
 * An archived Interaction is never Unanswered, and answers none.
 */
function isUnanswered(
  eb: ExpressionBuilder<WithInteraction, "i">,
): ExpressionWrapper<WithInteraction, "i", SqlBool> {
  return eb.and([
    eb("i.archived_at", "is", null),
    eb("i.direction", "=", "outgoing"),
    eb.or([
      eb("i.kind", "=", "email"),
      eb.and([eb("i.kind", "=", "call"), eb("i.outcome", "=", "not-reached")]),
    ]),
    eb("i.marked_answered", "=", false),
    eb.not(
      eb.exists(
        eb
          .selectFrom("interactions as answer")
          .innerJoin(
            "interaction_contact_persons as answer_cp",
            "answer_cp.interaction_id",
            "answer.id",
          )
          .innerJoin(
            "interaction_contact_persons as aimed_at",
            "aimed_at.contact_person_id",
            "answer_cp.contact_person_id",
          )
          .select(eb.lit(1).as("one"))
          .whereRef("aimed_at.interaction_id", "=", "i.id")
          .where("answer.archived_at", "is", null)
          .where("answer.direction", "=", "incoming")
          .where("answer.outcome", "=", "reached")
          .whereRef("answer.happened_at", ">", "i.happened_at"),
      ),
    ),
  ]);
}

/** One Interaction, naming everyone in it; undefined if there is none it may see. */
async function findInteraction(
  db: Db | Transaction<Database>,
  id: string,
  visible: Visible = "active",
): Promise<Interaction | undefined> {
  const [interaction] = await withParticipants(
    db,
    await interactionRows(db, visible).where("i.id", "=", id).execute(),
  );
  return interaction;
}

type InteractionRows = ReturnType<typeof interactionRows>;
type InteractionRow = Awaited<ReturnType<InteractionRows["execute"]>>[number];

/** One page of these Interactions, newest (or oldest) first by the moment each happened. */
async function readPage(
  db: Db,
  rows: InteractionRows,
  query: InteractionQueryData,
  first: "newest" | "oldest" = "newest",
): Promise<InteractionPage> {
  const direction = first === "newest" ? "desc" : "asc";
  const [items, count] = await Promise.all([
    rows
      .orderBy("i.happened_at", direction)
      .orderBy("i.created_at", direction)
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
      .select([
        "icp.interaction_id",
        "cp.id",
        "cp.first_name",
        "cp.last_name",
        "cp.archived_at",
        "cp.company_id",
      ])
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
        movedAway: cp.company_id !== row.company_id,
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
    unanswered: row.unanswered,
    markedAnswered: row.marked_answered,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  }));
}

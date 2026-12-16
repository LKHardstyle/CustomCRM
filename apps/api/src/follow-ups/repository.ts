import {
  hasAdminPowersEverywhere,
  type ArchivedFollowUp,
  type ArchivedFollowUpPage,
  type ArchivedFollowUpQueryData,
  type FollowUp,
  type FollowUpArchiveData,
  type FollowUpCount,
  type FollowUpCreateData,
  type FollowUpPage,
  type FollowUpQueryData,
  type FollowUpUpdateData,
  type HistoryChange,
  type HistoryPage,
  type HistoryQueryData,
} from "@customcrm/shared";
import { sql, type Transaction, type UpdateObject } from "kysely";
import type { Actor } from "../auth/actor.ts";
import { hasAdminPowers, readerHasAdminPowersAt, requireAdminPowers } from "../contacts/owners.ts";
import type { Database, Db } from "../db/database.ts";
import {
  changedFields,
  readHistory,
  recordCascade,
  recordChange,
  type CompanyCascade,
} from "../history/history.ts";
import {
  cannotChangeFollowUp,
  companyArchived,
  invalidRequest,
  notArchived,
  notFound,
  staleVersion,
  type FieldErrors,
} from "../http/errors.ts";

// Inputs here have already been parsed by the shared Zod schemas: trimmed, normalised, validated.

type FieldError = FieldErrors[number];
interface Company {
  id: string;
  name: string;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Plans a Follow-up at an active Company: 404 if there is no such active Company, 400 naming every
 * Contact person who is not active or doesn't work there, every User who is not active, a due date
 * earlier than the server's UTC date minus one day (by `now`), and a link to an Interaction that
 * is not active or not at that Company.
 *
 * Left out, the Users and Contact persons are copied from the Interaction it came after, as they
 * are now (those who may still be named), or else are the planning User and nobody.
 *
 * The Company, the Contact persons, the Users and the Interaction are locked until it is planned,
 * so none of them can be archived, moved or Deactivated in between.
 */
export async function planFollowUp(
  db: Db,
  companyId: string,
  input: FollowUpCreateData,
  plannedBy: string,
  now: Date,
): Promise<FollowUp> {
  return db.transaction().execute(async (trx) => {
    const company = await trx
      .selectFrom("companies")
      .select(["id", "name"])
      .where("id", "=", companyId)
      .where("archived_at", "is", null)
      .forShare()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The company");

    const interactionId = input.interactionId ?? null;
    const copied =
      interactionId === null ? undefined : await copiedPeople(trx, company, interactionId);
    const contactPersonIds = input.contactPersonIds ?? copied?.contactPersonIds ?? [];
    const userIds =
      input.userIds ??
      (copied === undefined || copied.userIds.length === 0 ? [plannedBy] : copied.userIds);

    await checkInput(
      trx,
      company,
      { contactPersonIds, userIds, dueDate: input.dueDate, interactionId },
      now,
      NOTHING_KEPT,
    );

    const { id } = await trx
      .insertInto("follow_ups")
      .values({
        company_id: company.id,
        description: input.description,
        due_on: input.dueDate,
        interaction_id: interactionId,
        created_by: plannedBy,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await replacePeople(trx, "follow_up_contact_persons", id, contactPersonIds);
    await replacePeople(trx, "follow_up_users", id, userIds);

    const followUp = await findFollowUp(trx, id);
    if (followUp === undefined) throw new Error("The planned Follow-up could not be read back");
    await recordChange(trx, {
      record: { followUpId: id },
      kind: "created",
      userId: plannedBy,
      changes: followUpChanges(null, followUp),
    });
    return followUp;
  });
}

/**
 * The Contact persons and Users of an Interaction at this Company who may be named on a new
 * Follow-up: the active ones, and the Contact persons who still work there. Undefined if there is
 * no such active Interaction there; `checkInput` names that.
 */
async function copiedPeople(
  trx: Transaction<Database>,
  company: Company,
  interactionId: string,
): Promise<{ contactPersonIds: string[]; userIds: string[] } | undefined> {
  const interaction = await trx
    .selectFrom("interactions")
    .select("id")
    .where("id", "=", interactionId)
    .where("company_id", "=", company.id)
    .where("archived_at", "is", null)
    .forShare()
    .executeTakeFirst();
  if (interaction === undefined) return undefined;
  const [contactPersons, users] = await Promise.all([
    trx
      .selectFrom("interaction_contact_persons as icp")
      .innerJoin("contact_persons as cp", "cp.id", "icp.contact_person_id")
      .select("cp.id")
      .where("icp.interaction_id", "=", interactionId)
      .where("cp.archived_at", "is", null)
      .where("cp.company_id", "=", company.id)
      .orderBy("cp.id")
      .execute(),
    trx
      .selectFrom("interaction_users as iu")
      .innerJoin("users as u", "u.id", "iu.user_id")
      .select("u.id")
      .where("iu.interaction_id", "=", interactionId)
      .where("u.deactivated_at", "is", null)
      .orderBy("u.id")
      .execute(),
  ]);
  return {
    contactPersonIds: contactPersons.map((row) => row.id),
    userIds: users.map((row) => row.id),
  };
}

/**
 * One Follow-up: 404 if there is no such one, or it is archived and the reader is neither an Admin
 * nor an Owner of its Company.
 */
export async function getFollowUp(db: Db, id: string, reader: Actor): Promise<FollowUp> {
  const followUp = await findReadable(db, id, reader);
  if (followUp === undefined) throw notFound("The Follow-up");
  return followUp;
}

/** One Follow-up, active or, for an Admin or an Owner of its Company, archived. */
async function findReadable(db: Db, id: string, reader: Actor): Promise<FollowUp | undefined> {
  const row = await followUpRows(db, "any").where("f.id", "=", id).executeTakeFirst();
  if (row === undefined) return undefined;
  if (row.archived_at !== null && !(await hasAdminPowers(db, row.company_id, reader))) {
    return undefined;
  }
  const [followUp] = await withPeople(db, [row]);
  return followUp;
}

/**
 * Edits an active Follow-up, everything but its Company, or marks it Done or undoes that: 404 if
 * there is no such active Follow-up, 403 unless the actor is one of its Users, an Owner of its
 * Company or an Admin, 409 if it is no longer at the version the client loaded, and 400 as
 * planning answers, except that people, a due date and a link already on it may stay. An edit
 * that changes nothing writes nothing.
 *
 * The Company, the Follow-up, the actor's Ownership and the people and Interaction it checks are
 * locked until the edit is made.
 */
export async function updateFollowUp(
  db: Db,
  id: string,
  input: FollowUpUpdateData,
  actor: Actor,
  now: Date,
): Promise<FollowUp> {
  const { version, ...fields } = input;
  return db.transaction().execute(async (trx) => {
    // The Company first, as planning and archiving lock it (see updateInteraction). A Follow-up's
    // Company never changes, so it can be looked up before anything is locked.
    const company = await trx
      .selectFrom("companies")
      .select(["id", "name"])
      .where("id", "=", (eb) =>
        eb.selectFrom("follow_ups").select("company_id").where("id", "=", id),
      )
      .where("archived_at", "is", null)
      .forShare()
      .executeTakeFirst();
    if (company === undefined) throw notFound("The Follow-up");
    const current = await trx
      .selectFrom("follow_ups")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    const before = await findFollowUp(trx, id);
    if (current === undefined || before === undefined) throw notFound("The Follow-up");

    // Judged on the Users before the edit: one who takes themselves off loses the right after.
    if (!(await mayChange(trx, before, actor))) throw cannotChangeFollowUp();
    if (current.version !== version) throw staleVersion();

    const kept: Kept = {
      contactPersonIds: new Set(before.contactPersons.map((cp) => cp.id)),
      userIds: new Set(before.users.map((user) => user.id)),
      dueDate: before.dueDate,
      interactionId: before.interaction?.id ?? null,
    };
    await checkInput(trx, company, fields, now, kept);
    if (!changesAnything(before, fields, kept)) return before;

    const doneChange =
      fields.done === undefined || fields.done === (before.done !== null)
        ? {}
        : fields.done
          ? { done_at: sql<Date>`now()`, done_by: actor.id }
          : { done_at: null, done_by: null };
    await trx
      .updateTable("follow_ups")
      .set({
        ...(fields.description === undefined ? {} : { description: fields.description }),
        ...(fields.dueDate === undefined ? {} : { due_on: fields.dueDate }),
        ...(fields.interactionId === undefined ? {} : { interaction_id: fields.interactionId }),
        ...doneChange,
        version: sql`version + 1`,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .execute();
    if (fields.contactPersonIds !== undefined) {
      await replacePeople(trx, "follow_up_contact_persons", id, fields.contactPersonIds);
    }
    if (fields.userIds !== undefined) {
      await replacePeople(trx, "follow_up_users", id, fields.userIds);
    }

    const after = await findFollowUp(trx, id);
    if (after === undefined) throw new Error("The edited Follow-up could not be read back");
    await recordChange(trx, {
      record: { followUpId: id },
      kind: "edited",
      userId: actor.id,
      changes: followUpChanges(before, after),
    });
    return after;
  });
}

/**
 * Whether the actor may edit this Follow-up and mark it Done (ADR 0006, as amended): one of its
 * Users, an Admin, or a current Owner of its Company. The Owner row is locked, so nobody stops
 * being an Owner until the change is made.
 */
async function mayChange(
  trx: Transaction<Database>,
  followUp: FollowUp,
  actor: Actor,
): Promise<boolean> {
  if (followUp.users.some((user) => user.id === actor.id)) return true;
  if (hasAdminPowersEverywhere(actor.role)) return true;
  const owner = await trx
    .selectFrom("company_owners")
    .select("user_id")
    .where("company_id", "=", followUp.company.id)
    .where("user_id", "=", actor.id)
    .forShare()
    .executeTakeFirst();
  return owner !== undefined;
}

/** The fields of a Follow-up that History lists by value, named as the API names them. */
const FOLLOW_UP_FIELDS = ["description", "dueDate", "interactionId"] as const;

/**
 * What changed between two versions of a Follow-up, for its History; `before` is null for one
 * being planned. The Contact persons and Users who were removed or added are listed one by one,
 * by name as it was at the time: a removed one as the old value, an added one as the new.
 */
function followUpChanges(before: FollowUp | null, after: FollowUp): HistoryChange[] {
  const values = (followUp: FollowUp) => ({
    description: followUp.description,
    dueDate: followUp.dueDate,
    interactionId: followUp.interaction?.id ?? null,
  });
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
  const contactPersons = (followUp: FollowUp | null) =>
    (followUp?.contactPersons ?? []).map((cp) => ({
      id: cp.id,
      name: `${cp.firstName} ${cp.lastName}`,
    }));
  const users = (followUp: FollowUp | null) =>
    (followUp?.users ?? []).map((user) => ({ id: user.id, name: user.displayName }));
  const wasDone = before !== null && before.done !== null;
  const isDone = after.done !== null;
  return [
    ...changedFields(FOLLOW_UP_FIELDS, before === null ? null : values(before), values(after)),
    // Every Follow-up is planned not Done, so only an edit lists whether it is Done.
    ...(before !== null && wasDone !== isDone
      ? [{ field: "done", old: String(wasDone), new: String(isDone) }]
      : []),
    ...people("contactPersons", contactPersons(before), contactPersons(after)),
    ...people("users", users(before), users(after)),
  ];
}

/** Whether an edit changes anything of the Follow-up. */
function changesAnything(
  before: FollowUp,
  fields: Omit<FollowUpUpdateData, "version">,
  kept: Kept,
): boolean {
  const differs = <T>(value: T | undefined, current: T): boolean =>
    value !== undefined && value !== current;
  const sameIds = (ids: readonly string[] | undefined, current: ReadonlySet<string>): boolean =>
    ids === undefined || (ids.length === current.size && ids.every((id) => current.has(id)));
  return (
    differs(fields.description, before.description) ||
    differs(fields.dueDate, before.dueDate) ||
    differs(fields.interactionId, kept.interactionId) ||
    differs(fields.done, before.done !== null) ||
    !sameIds(fields.contactPersonIds, kept.contactPersonIds) ||
    !sameIds(fields.userIds, kept.userIds)
  );
}

/** Names exactly these people on the Follow-up, keeping those who stay. */
async function replacePeople(
  trx: Transaction<Database>,
  table: "follow_up_contact_persons" | "follow_up_users",
  followUpId: string,
  ids: readonly string[],
): Promise<void> {
  const column = table === "follow_up_users" ? "user_id" : "contact_person_id";
  let removed = trx.deleteFrom(table).where("follow_up_id", "=", followUpId);
  // `not in ()` is not SQL: with nobody left, everybody goes.
  if (ids.length > 0) removed = removed.where(column, "not in", ids);
  await removed.execute();
  if (ids.length === 0) return;
  await trx
    .insertInto(table)
    .values(
      ids.map((id) =>
        table === "follow_up_users"
          ? { follow_up_id: followUpId, user_id: id }
          : { follow_up_id: followUpId, contact_person_id: id },
      ),
    )
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/**
 * What is already on a Follow-up and may stay on it whatever became of it: people archived,
 * moved or Deactivated since, a due date that has passed, a link to an Interaction archived since.
 */
interface Kept {
  contactPersonIds: ReadonlySet<string>;
  userIds: ReadonlySet<string>;
  dueDate: string | null;
  interactionId: string | null;
}

const NOTHING_KEPT: Kept = {
  contactPersonIds: new Set(),
  userIds: new Set(),
  dueDate: null,
  interactionId: null,
};

/**
 * Checks what is given of a Follow-up being planned or edited, and answers 400 naming every
 * problem at its place. What is in `kept` is already on it and may stay. Locks the people and the
 * Interaction it checks.
 */
async function checkInput(
  trx: Transaction<Database>,
  company: Company,
  input: {
    contactPersonIds?: readonly string[] | undefined;
    userIds?: readonly string[] | undefined;
    dueDate?: string | undefined;
    interactionId?: string | null | undefined;
  },
  now: Date,
  kept: Kept,
): Promise<void> {
  const errors = [
    ...(input.contactPersonIds === undefined
      ? []
      : await contactPersonErrors(trx, company, input.contactPersonIds, kept.contactPersonIds)),
    ...(input.userIds === undefined ? [] : await userErrors(trx, input.userIds, kept.userIds)),
    ...(input.interactionId === undefined ||
    input.interactionId === null ||
    input.interactionId === kept.interactionId
      ? []
      : await interactionErrors(trx, company, input.interactionId)),
  ];
  // Still today somewhere: not earlier than the server's UTC date minus one day.
  const earliest = new Date(now.getTime() - DAY).toISOString().slice(0, 10);
  if (input.dueDate !== undefined && input.dueDate !== kept.dueDate && input.dueDate < earliest) {
    errors.push({
      path: "/dueDate",
      message: "A Follow-up can't be due on a day that has passed.",
    });
  }
  if (errors.length > 0) throw invalidRequest(400, errors);
}

/**
 * Locks the Contact persons and names each one who is not active or doesn't work there, unless
 * they are kept.
 */
async function contactPersonErrors(
  trx: Transaction<Database>,
  company: Company,
  ids: readonly string[],
  kept: ReadonlySet<string>,
): Promise<FieldError[]> {
  if (ids.length === 0) return [];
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
    if (kept.has(id)) return [];
    const name = `${row.first_name} ${row.last_name}`;
    if (row.archived_at !== null) return [{ path, message: `${name} has been archived.` }];
    if (row.company_id !== company.id) {
      return [{ path, message: `${name} doesn't work for ${company.name}.` }];
    }
    return [];
  });
}

/** Locks the Users and names each one who is not active, unless they are kept. */
async function userErrors(
  trx: Transaction<Database>,
  ids: readonly string[],
  kept: ReadonlySet<string>,
): Promise<FieldError[]> {
  if (ids.length === 0) return [];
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
    if (row.deactivated_at !== null && !kept.has(id)) {
      return [{ path, message: `${row.display_name} no longer has access.` }];
    }
    return [];
  });
}

/** Locks the Interaction and names it unless it is active and at the Follow-up's Company. */
async function interactionErrors(
  trx: Transaction<Database>,
  company: Company,
  id: string,
): Promise<FieldError[]> {
  const row = await trx
    .selectFrom("interactions")
    .select(["company_id", "archived_at"])
    .where("id", "=", id)
    .forShare()
    .executeTakeFirst();
  const path = "/interactionId";
  if (row === undefined) return [{ path, message: "There is no such Interaction." }];
  if (row.archived_at !== null) return [{ path, message: "That Interaction has been archived." }];
  if (row.company_id !== company.id) {
    return [{ path, message: `That Interaction didn't take place with ${company.name}.` }];
  }
  return [];
}

/**
 * A Follow-up's History, newest first: 404 if there is no such Follow-up. Every User reads an
 * active one's; an archived one's only an Admin or an Owner of its Company.
 */
export async function followUpHistory(
  db: Db,
  id: string,
  query: HistoryQueryData,
  reader: Actor,
): Promise<HistoryPage> {
  if ((await findReadable(db, id, reader)) === undefined) throw notFound("The Follow-up");
  return readHistory(db, { followUpId: id }, query);
}

// ---------- Archiving ----------

/**
 * Archives an active Follow-up on its own: 404 if there is no such active Follow-up, 403 unless
 * the actor is an Admin or an Owner of its Company (its creator and Users get no extra right),
 * 409 if it is no longer at the version the client loaded. Its Company is locked first, as an
 * edit locks it, so the Company can't be archived at the same moment.
 */
export async function archiveFollowUp(
  db: Db,
  id: string,
  { version, note }: FollowUpArchiveData,
  actor: Actor,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const followUp = await trx
      .selectFrom("follow_ups")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    // No such Follow-up, an archived one, or one of an archived Company (archived along with it).
    if (company?.archived_at !== null || followUp === undefined) {
      throw notFound("The Follow-up");
    }
    await requireAdminPowers(trx, [company.id], actor);
    if (followUp.version !== version) throw staleVersion();

    await trx.updateTable("follow_ups").set(archived("on its own")).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { followUpId: id },
      kind: "archived",
      userId: actor.id,
      changes: [],
      note,
    });
  });
}

/**
 * Restores an archived Follow-up: 404 if there is no such archived Follow-up, 403 unless the actor
 * is an Admin or an Owner of its Company, 409 (`company-archived`) while its Company is archived,
 * whatever the version, and 409 if it is no longer at the version the client loaded. Restoring
 * the Company restores those archived along with it.
 */
export async function restoreFollowUp(
  db: Db,
  id: string,
  { version, note }: FollowUpArchiveData,
  actor: Actor,
): Promise<FollowUp> {
  return db.transaction().execute(async (trx) => {
    const company = await lockCompanyOf(trx, id);
    const followUp = await trx
      .selectFrom("follow_ups")
      .select("version")
      .where("id", "=", id)
      .where("archived_at", "is not", null)
      .forUpdate()
      .executeTakeFirst();
    if (company === undefined || followUp === undefined) {
      throw notArchived("The archived Follow-up");
    }
    await requireAdminPowers(trx, [company.id], actor);
    // Reloading wouldn't help while its Company is archived, so that is said first.
    if (company.archived_at !== null) throw companyArchived(company.name, "Follow-up");
    if (followUp.version !== version) throw staleVersion();

    await trx.updateTable("follow_ups").set(RESTORED).where("id", "=", id).execute();
    await recordChange(trx, {
      record: { followUpId: id },
      kind: "restored",
      userId: actor.id,
      changes: [],
      note,
    });
    const restored = await findFollowUp(trx, id);
    if (restored === undefined) throw new Error("The restored Follow-up could not be read back");
    return restored;
  });
}

/**
 * Locks the Company of a Follow-up, active or archived, so that it can't be archived or restored
 * until the Follow-up's change is made; undefined if there is no such Follow-up.
 */
function lockCompanyOf(trx: Transaction<Database>, followUpId: string) {
  return trx
    .selectFrom("companies")
    .select(["id", "name", "archived_at"])
    .where("id", "=", (eb) =>
      eb.selectFrom("follow_ups").select("company_id").where("id", "=", followUpId),
    )
    .forShare()
    .executeTakeFirst();
}

/** What archiving sets on a Follow-up: archived on its own, or along with its Company. */
function archived(
  how: "on its own" | "along with its Company",
): UpdateObject<Database, "follow_ups"> {
  return {
    archived_at: sql`now()`,
    archived_along_with_company: how === "along with its Company",
    version: sql`version + 1`,
    updated_at: sql`now()`,
  };
}

/** What restoring sets on a Follow-up. */
const RESTORED: UpdateObject<Database, "follow_ups"> = {
  archived_at: null,
  archived_along_with_company: null,
  version: sql`version + 1`,
  updated_at: sql`now()`,
};

/**
 * Archives the active Follow-ups of a Company being archived, Done or not, each with an entry in
 * its own History that points to the Company's. The caller has locked the Company.
 */
export async function archiveFollowUpsAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const archivedIds = await cascade.trx
    .updateTable("follow_ups")
    .set(archived("along with its Company"))
    .where("company_id", "=", cascade.companyId)
    .where("archived_at", "is", null)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "archived",
    archivedIds.map(({ id }) => ({ followUpId: id })),
  );
}

/**
 * Restores the Follow-ups archived along with a Company being restored, each with an entry in its
 * own History that points to the Company's. Those archived on their own stay archived. The caller
 * has locked the Company.
 */
export async function restoreFollowUpsAlongWithCompany(cascade: CompanyCascade): Promise<void> {
  const restoredIds = await cascade.trx
    .updateTable("follow_ups")
    .set(RESTORED)
    .where("company_id", "=", cascade.companyId)
    .where("archived_along_with_company", "=", true)
    .returning("id")
    .execute();
  await recordCascade(
    cascade,
    "restored",
    restoredIds.map(({ id }) => ({ followUpId: id })),
  );
}

// ---------- Lists ----------

/** A Company's Follow-ups, oldest due first: 404 if there is no such active Company. */
export async function companyFollowUps(
  db: Db,
  companyId: string,
  query: FollowUpQueryData,
): Promise<FollowUpPage> {
  const company = await db
    .selectFrom("companies")
    .select("id")
    .where("id", "=", companyId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (company === undefined) throw notFound("The company");
  return readPage(db, followUpRows(db).where("f.company_id", "=", companyId), query);
}

/**
 * A Contact person's Follow-ups, oldest due first: 404 if there is no such active Contact person.
 * Those planned before a move stay listed, at the Company they were planned with.
 */
export async function contactPersonFollowUps(
  db: Db,
  contactPersonId: string,
  query: FollowUpQueryData,
): Promise<FollowUpPage> {
  const contactPerson = await db
    .selectFrom("contact_persons")
    .select("id")
    .where("id", "=", contactPersonId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (contactPerson === undefined) throw notFound("The Contact person");
  return readPage(
    db,
    followUpRows(db).where("f.id", "in", (eb) =>
      eb
        .selectFrom("follow_up_contact_persons")
        .select("follow_up_id")
        .where("contact_person_id", "=", contactPersonId),
    ),
    query,
  );
}

/**
 * The Follow-ups planned after an Interaction, oldest due first: 404 if there is no such active
 * Interaction.
 */
export async function interactionFollowUps(
  db: Db,
  interactionId: string,
  query: FollowUpQueryData,
): Promise<FollowUpPage> {
  const interaction = await db
    .selectFrom("interactions")
    .select("id")
    .where("id", "=", interactionId)
    .where("archived_at", "is", null)
    .executeTakeFirst();
  if (interaction === undefined) throw notFound("The Interaction");
  return readPage(db, followUpRows(db).where("f.interaction_id", "=", interactionId), query);
}

/**
 * The Follow-ups for a User, at any active Company, oldest due first: 404 if there is no such
 * User. A Deactivated User's are listed too.
 */
export async function userFollowUps(
  db: Db,
  userId: string,
  query: FollowUpQueryData,
): Promise<FollowUpPage> {
  const user = await db
    .selectFrom("users")
    .select("id")
    .where("id", "=", userId)
    .executeTakeFirst();
  if (user === undefined) throw notFound("The User");
  return readPage(db, followUpRows(db).where("f.id", "in", forUser(db, userId)), query);
}

/**
 * The navigation count: the User's Follow-ups at active Companies that are not Done and are due on
 * or before `today`, the viewer's local date.
 */
export async function followUpCount(db: Db, userId: string, today: string): Promise<FollowUpCount> {
  const row = await followUpRows(db)
    .clearSelect()
    .select(sql<number>`count(*)::int`.as("count"))
    .where("f.id", "in", forUser(db, userId))
    .where("f.done_at", "is", null)
    .where("f.due_on", "<=", today)
    .executeTakeFirstOrThrow();
  return { count: row.count };
}

/** The ids of the Follow-ups for this User, as a subquery. */
function forUser(db: Db, userId: string) {
  return db.selectFrom("follow_up_users").select("follow_up_id").where("user_id", "=", userId);
}

/**
 * The archived Follow-ups, most recently archived first, with whether each was archived along with
 * its Company and whether that Company is archived. For the Archived view: those of the Companies
 * the reader has an Admin's powers at.
 */
export async function listArchivedFollowUps(
  db: Db,
  query: ArchivedFollowUpQueryData,
  reader: Actor,
): Promise<ArchivedFollowUpPage> {
  const rows = followUpRows(db, "archived").where((eb) =>
    readerHasAdminPowersAt(db, reader, eb.ref("f.company_id")),
  );
  const [page, count] = await Promise.all([
    rows
      .orderBy("f.archived_at", "desc")
      .orderBy("f.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    rows
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  const followUps = await withPeople(db, page);
  return {
    items: page.map((row, index): ArchivedFollowUp => {
      const followUp = followUps[index];
      if (followUp === undefined || row.archived_at === null) {
        throw new Error("Expected an archived Follow-up");
      }
      return {
        ...followUp,
        company: { ...followUp.company, archived: row.company_archived_at !== null },
        archivedAt: row.archived_at.toISOString(),
        archivedAlongWithCompany: row.archived_along_with_company === true,
      };
    }),
    total: count.total,
  };
}

// ---------- Reading ----------

/** Which Follow-ups to read: active ones at active Companies, archived ones, or any. */
type Visible = "active" | "archived" | "any";

/**
 * Follow-ups, active ones at active Companies unless `visible` says otherwise, with their Company,
 * the Interaction they came after, who planned them and who marked them Done.
 */
function followUpRows(db: Db | Transaction<Database>, visible: Visible = "active") {
  const rows = db
    .selectFrom("follow_ups as f")
    .innerJoin("companies as c", "c.id", "f.company_id")
    .innerJoin("users as creator", "creator.id", "f.created_by")
    .leftJoin("users as marker", "marker.id", "f.done_by")
    .leftJoin("interactions as i", "i.id", "f.interaction_id")
    .select([
      "f.id",
      "f.company_id",
      "c.name as company_name",
      "f.description",
      // A calendar day as text, so that no time zone can shift it to another day.
      sql<string>`to_char(f.due_on, 'YYYY-MM-DD')`.as("due_date"),
      "i.id as interaction_id",
      "i.kind as interaction_kind",
      "i.happened_at as interaction_happened_at",
      "i.archived_at as interaction_archived_at",
      "creator.id as creator_id",
      "creator.display_name as creator_name",
      "creator.deactivated_at as creator_deactivated_at",
      "f.done_at",
      "marker.id as marker_id",
      "marker.display_name as marker_name",
      "marker.deactivated_at as marker_deactivated_at",
      "f.created_at",
      "f.updated_at",
      "f.version",
      "f.archived_at",
      "f.archived_along_with_company",
      "c.archived_at as company_archived_at",
    ]);
  // Archiving a Company archives its Follow-ups, so an active one's Company is active too.
  if (visible === "active") {
    return rows.where("f.archived_at", "is", null).where("c.archived_at", "is", null);
  }
  if (visible === "archived") return rows.where("f.archived_at", "is not", null);
  return rows;
}

type FollowUpRows = ReturnType<typeof followUpRows>;
type FollowUpRow = Awaited<ReturnType<FollowUpRows["execute"]>>[number];

/** One active Follow-up, naming everyone on it; undefined if there is none. */
async function findFollowUp(
  db: Db | Transaction<Database>,
  id: string,
): Promise<FollowUp | undefined> {
  const [followUp] = await withPeople(db, await followUpRows(db).where("f.id", "=", id).execute());
  return followUp;
}

/** One page of these Follow-ups, oldest due first, not Done unless `includeDone`. */
async function readPage(
  db: Db,
  rows: FollowUpRows,
  query: FollowUpQueryData,
): Promise<FollowUpPage> {
  const wanted = query.includeDone ? rows : rows.where("f.done_at", "is", null);
  const [items, count] = await Promise.all([
    wanted
      .orderBy("f.due_on")
      .orderBy("f.created_at")
      .orderBy("f.id")
      .limit(query.limit)
      .offset(query.offset)
      .execute(),
    wanted
      .clearSelect()
      .select(sql<number>`count(*)::int`.as("total"))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: await withPeople(db, items), total: count.total };
}

/** The Follow-ups of these rows, in the same order, naming their Contact persons and Users. */
async function withPeople(
  db: Db | Transaction<Database>,
  rows: FollowUpRow[],
): Promise<FollowUp[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [contactPersons, users] = await Promise.all([
    db
      .selectFrom("follow_up_contact_persons as fcp")
      .innerJoin("contact_persons as cp", "cp.id", "fcp.contact_person_id")
      .select([
        "fcp.follow_up_id",
        "cp.id",
        "cp.company_id",
        "cp.first_name",
        "cp.last_name",
        "cp.archived_at",
      ])
      .where("fcp.follow_up_id", "in", ids)
      .orderBy(sql`lower(cp.last_name)`)
      .orderBy(sql`lower(cp.first_name)`)
      .orderBy("cp.id")
      .execute(),
    db
      .selectFrom("follow_up_users as fu")
      .innerJoin("users as u", "u.id", "fu.user_id")
      .select(["fu.follow_up_id", "u.id", "u.display_name", "u.deactivated_at"])
      .where("fu.follow_up_id", "in", ids)
      .orderBy(sql`lower(u.display_name)`)
      .orderBy("u.id")
      .execute(),
  ]);

  return rows.map((row) => ({
    id: row.id,
    company: { id: row.company_id, name: row.company_name },
    contactPersons: contactPersons
      .filter((cp) => cp.follow_up_id === row.id)
      .map((cp) => ({
        id: cp.id,
        firstName: cp.first_name,
        lastName: cp.last_name,
        archived: cp.archived_at !== null,
        movedAway: cp.company_id !== row.company_id,
      })),
    users: users
      .filter((user) => user.follow_up_id === row.id)
      .map((user) => ({
        id: user.id,
        displayName: user.display_name,
        deactivated: user.deactivated_at !== null,
      })),
    description: row.description,
    dueDate: row.due_date,
    interaction:
      row.interaction_id === null ||
      row.interaction_kind === null ||
      row.interaction_happened_at === null
        ? null
        : {
            id: row.interaction_id,
            kind: row.interaction_kind,
            happenedAt: row.interaction_happened_at.toISOString(),
            archived: row.interaction_archived_at !== null,
          },
    createdBy: {
      id: row.creator_id,
      displayName: row.creator_name,
      deactivated: row.creator_deactivated_at !== null,
    },
    done:
      row.done_at === null || row.marker_id === null || row.marker_name === null
        ? null
        : {
            by: {
              id: row.marker_id,
              displayName: row.marker_name,
              deactivated: row.marker_deactivated_at !== null,
            },
            at: row.done_at.toISOString(),
          },
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  }));
}

import { hasAdminPowersEverywhere, type CompanyOwner, type HistoryChange } from "@customcrm/shared";
import {
  sql,
  type Expression,
  type SelectQueryBuilder,
  type SqlBool,
  type Transaction,
} from "kysely";
import type { Actor } from "../auth/actor.ts";
import type { Database, Db } from "../db/database.ts";
import {
  cannotChangeOwners,
  invalidRequest,
  ownerOrAdminRequired,
  type FieldErrors,
} from "../http/errors.ts";

/**
 * Owners of Companies (see GLOSSARY.md, Owner; ADR 0006): who looks after each Company.
 */

/** The Owners of each of these Companies, by name. A Company with none has an empty list. */
export async function ownersOf(
  db: Db | Transaction<Database>,
  companyIds: readonly string[],
): Promise<Map<string, CompanyOwner[]>> {
  const owners = new Map<string, CompanyOwner[]>(companyIds.map((id) => [id, []]));
  if (companyIds.length === 0) return owners;
  const rows = await db
    .selectFrom("company_owners as o")
    .innerJoin("users as u", "u.id", "o.user_id")
    .select(["o.company_id", "u.id", "u.display_name", "u.deactivated_at"])
    .where("o.company_id", "in", companyIds)
    .orderBy(sql`lower(u.display_name)`)
    .orderBy("u.id")
    .execute();
  for (const row of rows) {
    owners.get(row.company_id)?.push({
      id: row.id,
      displayName: row.display_name,
      deactivated: row.deactivated_at !== null,
    });
  }
  return owners;
}

/** Makes exactly these Users the Company's Owners, keeping those who stay. */
export async function replaceOwners(
  trx: Transaction<Database>,
  companyId: string,
  userIds: readonly string[],
): Promise<void> {
  let removed = trx.deleteFrom("company_owners").where("company_id", "=", companyId);
  if (userIds.length > 0) removed = removed.where("user_id", "not in", userIds);
  await removed.execute();
  if (userIds.length === 0) return;
  await trx
    .insertInto("company_owners")
    .values(userIds.map((userId) => ({ company_id: companyId, user_id: userId })))
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/** The first Owners of a Company being created, checked: its History changes, and how to add them. */
export interface FirstOwners {
  changes: HistoryChange[];
  /** Makes them the Owners of the Company, once it exists. */
  addTo: (companyId: string) => Promise<void>;
}

/**
 * Checks the Owners a Company is created with, before it is: refused with 403 if a Member names
 * themselves, with 400 if one is Deactivated or doesn't exist (ADR 0006). `sent` is the list the
 * client sent, repeats included, so a refusal points at the place they sent it.
 */
export async function checkFirstOwners(
  trx: Transaction<Database>,
  sent: readonly string[],
  actor: Actor,
): Promise<FirstOwners> {
  const wanted = [...new Set(sent)];
  const addedNames = await checkAdded(trx, sent, wanted, actor);
  return {
    changes: addedNames.map((name) => ({ field: "owners", old: null, new: name })),
    addTo: (companyId) => replaceOwners(trx, companyId, wanted),
  };
}

/**
 * Makes `sent` the Company's Owners, if that changes them, and returns the History changes: each
 * Owner removed and added, by name as it is now. Call inside the transaction that has locked the
 * Company row, so the check reads its current Owners (ADR 0006).
 *
 * Refused with 403 unless the actor is an Admin or one of its current Owners, and if a Member
 * would add themselves; with 400 if an added User is Deactivated or doesn't exist. Owners who stay
 * may be Deactivated. `sent` is the list the client sent, repeats included, so a refusal points
 * at the place they sent it.
 */
export async function changeOwners(
  trx: Transaction<Database>,
  companyId: string,
  sent: readonly string[],
  actor: Actor,
): Promise<HistoryChange[]> {
  const wanted = [...new Set(sent)];
  const current = (await ownersOf(trx, [companyId])).get(companyId) ?? [];
  const currentIds = new Set(current.map((owner) => owner.id));
  const removed = current.filter((owner) => !wanted.includes(owner.id));
  const added = wanted.filter((id) => !currentIds.has(id));
  if (removed.length === 0 && added.length === 0) return [];

  if (!hasAdminPowersEverywhere(actor.role) && !currentIds.has(actor.id)) {
    throw cannotChangeOwners(
      "Only an Admin or one of this Company's Owners can change its Owners.",
    );
  }
  const addedNames = await checkAdded(trx, sent, added, actor);
  await replaceOwners(trx, companyId, wanted);
  return [
    ...removed.map((owner) => ({ field: "owners", old: owner.displayName, new: null })),
    ...addedNames.map((name) => ({ field: "owners", old: null, new: name })),
  ];
}

/**
 * Checks the Users being added as Owners and returns their names, sorted: 403 if a Member adds
 * themselves, 400 if one is Deactivated or doesn't exist.
 */
async function checkAdded(
  trx: Transaction<Database>,
  sent: readonly string[],
  added: readonly string[],
  actor: Actor,
): Promise<string[]> {
  if (!hasAdminPowersEverywhere(actor.role) && added.includes(actor.id)) {
    throw cannotChangeOwners(
      "A Member can't make themselves an Owner. Ask an Admin or one of its Owners.",
    );
  }
  return activeUserNames(trx, sent, added);
}

/**
 * Whether the actor has an Admin's powers at this Company (ADR 0006): an Admin everywhere, a
 * Member at a Company they currently own. For reads, and as a first check before a change has
 * locked the Company; the change itself calls `requireAdminPowers`.
 */
export async function hasAdminPowers(
  db: Db | Transaction<Database>,
  companyId: string,
  actor: Actor,
): Promise<boolean> {
  if (hasAdminPowersEverywhere(actor.role)) return true;
  const row = await db
    .selectFrom("company_owners")
    .select("user_id")
    .where("company_id", "=", companyId)
    .where("user_id", "=", actor.id)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Refuses with 403 unless the actor has an Admin's powers at each of these Companies: is an
 * Admin, or one of its current Owners. Call inside the transaction of the change: it locks the
 * Owner rows it reads, so nobody can stop being an Owner until the change is made, and someone
 * removed a moment earlier is refused.
 */
export async function requireAdminPowers(
  trx: Transaction<Database>,
  companyIds: readonly string[],
  actor: Actor,
): Promise<void> {
  if (hasAdminPowersEverywhere(actor.role)) return;
  const wanted = [...new Set(companyIds)];
  if (wanted.length === 0) return;
  const owned = await trx
    .selectFrom("company_owners")
    .select("company_id")
    .where("company_id", "in", wanted)
    .where("user_id", "=", actor.id)
    .forShare()
    .execute();
  if (owned.length < wanted.length) throw ownerOrAdminRequired();
}

/** The Companies, active or archived, that this User owns, as a query of their ids. */
function ownedBy(
  db: Db,
  userId: string,
): SelectQueryBuilder<Database, "company_owners", { company_id: string }> {
  return db.selectFrom("company_owners").select("company_id").where("user_id", "=", userId);
}

/**
 * Whether the reader has an Admin's powers at the Company `companyId` names (ADR 0006), as a
 * condition for a query: always for an Admin, at the Companies they own for a Member. For the
 * Archived view's lists, which show each User only those records.
 */
export function readerHasAdminPowersAt(
  db: Db,
  reader: Actor,
  companyId: Expression<string>,
): Expression<SqlBool> {
  return hasAdminPowersEverywhere(reader.role)
    ? sql<SqlBool>`true`
    : sql<SqlBool>`${companyId} in (${ownedBy(db, reader.id)})`;
}

/** The Companies, active or archived, that this User owns. */
export async function companiesOwnedBy(db: Db, userId: string): Promise<string[]> {
  const rows = await ownedBy(db, userId).orderBy("company_id").execute();
  return rows.map((row) => row.company_id);
}

/**
 * Locks the Users being added and returns their names, sorted: 400 naming each one who is
 * Deactivated or doesn't exist, at the first place the client sent them in `sent`.
 */
async function activeUserNames(
  trx: Transaction<Database>,
  sent: readonly string[],
  added: readonly string[],
): Promise<string[]> {
  if (added.length === 0) return [];
  const rows = await trx
    .selectFrom("users")
    .select(["id", "display_name", "deactivated_at"])
    .where("id", "in", added)
    .forShare()
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const addedIds = new Set(added);
  const named = new Set<string>();
  const errors: FieldErrors = [];
  sent.forEach((id, index) => {
    if (!addedIds.has(id) || named.has(id)) return;
    named.add(id);
    const path = `/ownerIds/${String(index)}`;
    const row = byId.get(id);
    if (row === undefined) errors.push({ path, message: "There is no such User." });
    else if (row.deactivated_at !== null) {
      errors.push({ path, message: `${row.display_name} no longer has access.` });
    }
  });
  if (errors.length > 0) throw invalidRequest(400, errors);
  return rows
    .filter((row) => addedIds.has(row.id))
    .map((row) => row.display_name)
    .sort((a, b) => a.localeCompare(b));
}

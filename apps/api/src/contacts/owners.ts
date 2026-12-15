import { roleIncludes, type CompanyOwner, type HistoryChange, type Role } from "@customcrm/shared";
import { sql, type SelectQueryBuilder, type Transaction } from "kysely";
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

/** The signed-in User changing a Company's Owners. */
export interface Actor {
  id: string;
  role: Role;
}

/**
 * Makes `wanted` the Company's Owners, if that changes them, and returns the History changes: each
 * Owner removed and added, by name as it is now. Call inside the transaction that has locked the
 * Company row, so the check reads its current Owners (ADR 0006).
 *
 * Refused with 403 unless the actor is an Admin or, for an existing Company, one of its current
 * Owners, and if a Member would add themselves; with 400 if an added User is Deactivated or
 * doesn't exist. Owners who stay may be Deactivated.
 */
export async function changeOwners(
  trx: Transaction<Database>,
  company: { id: string; isNew: boolean },
  wanted: readonly string[],
  actor: Actor,
): Promise<HistoryChange[]> {
  const current = (await ownersOf(trx, [company.id])).get(company.id) ?? [];
  const currentIds = new Set(current.map((owner) => owner.id));
  const wantedIds = new Set(wanted);
  const removed = current.filter((owner) => !wantedIds.has(owner.id));
  const added = wanted.filter((id) => !currentIds.has(id));
  if (removed.length === 0 && added.length === 0) return [];

  if (!roleIncludes(actor.role, "admin")) {
    if (!company.isNew && !currentIds.has(actor.id)) {
      throw cannotChangeOwners(
        "Only an Admin or one of this Company's Owners can change its Owners.",
      );
    }
    if (added.includes(actor.id)) {
      throw cannotChangeOwners(
        "A Member can't make themselves an Owner. Ask an Admin or one of its Owners.",
      );
    }
  }

  const addedNames = await activeUserNames(trx, wanted, added);
  await replaceOwners(trx, company.id, wanted);
  return [
    ...removed.map((owner) => ({ field: "owners", old: owner.displayName, new: null })),
    ...addedNames.map((name) => ({ field: "owners", old: null, new: name })),
  ];
}

/**
 * Whether the actor has an Admin's powers at this Company (ADR 0006): an Admin everywhere, a
 * Member at a Company they currently own. For reads; a change calls `requireAdminPowers`.
 */
export async function hasAdminPowers(
  db: Db | Transaction<Database>,
  companyId: string,
  actor: Actor,
): Promise<boolean> {
  if (roleIncludes(actor.role, "admin")) return true;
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
  if (roleIncludes(actor.role, "admin")) return;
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
export function ownedBy(
  db: Db,
  userId: string,
): SelectQueryBuilder<Database, "company_owners", { company_id: string }> {
  return db.selectFrom("company_owners").select("company_id").where("user_id", "=", userId);
}

/** The Companies, active or archived, that this User owns. */
export async function companiesOwnedBy(db: Db, userId: string): Promise<string[]> {
  const rows = await ownedBy(db, userId).orderBy("company_id").execute();
  return rows.map((row) => row.company_id);
}

/**
 * Locks the Users being added and returns their names, sorted: 400 naming each one
 * who is Deactivated or doesn't exist, by their place in `wanted`.
 */
async function activeUserNames(
  trx: Transaction<Database>,
  wanted: readonly string[],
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
  const errors: FieldErrors = [];
  wanted.forEach((id, index) => {
    if (!addedIds.has(id)) return;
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

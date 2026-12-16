import type { Transaction } from "kysely";
import type { Database } from "../db/database.ts";
import type { FieldErrors } from "../http/errors.ts";

// The checks on the people named on an Interaction or a Follow-up, which follow the same rules.

type FieldError = FieldErrors[number];

/**
 * Locks the Contact persons and names each one who is not active or doesn't work for the
 * Company, at their place in `ids` (`/contactPersonIds/1`), unless they are among `kept`: already
 * on the record, so they may stay whatever became of them.
 */
export async function contactPersonErrors(
  trx: Transaction<Database>,
  company: { id: string; name: string },
  ids: readonly string[],
  kept: ReadonlySet<string>,
): Promise<FieldError[]> {
  // `in ()` is not SQL.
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

/**
 * Locks the Users and names each one who is not active, at their place in `ids`
 * (`/userIds/0`), unless they are among `kept`.
 */
export async function userErrors(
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

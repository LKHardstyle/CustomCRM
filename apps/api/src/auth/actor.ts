import type { Role } from "@customcrm/shared";

/**
 * The signed-in User acting on the records, with their Role: the author of any change, and who
 * checks that depend on both the User and the record (Owners, archiving, restoring, reading
 * archived records) are made for.
 */
export interface Actor {
  id: string;
  role: Role;
}

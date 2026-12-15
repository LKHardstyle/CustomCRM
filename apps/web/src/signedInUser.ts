import { ARCHIVE_ROLE, roleIncludes, type User } from "@customcrm/shared";
import { createContext, useContext } from "react";

/** The signed-in User, provided by the signed-in layout to every page inside it. */
export const SignedInUserContext = createContext<User | null>(null);

/** The Companies the signed-in User owns, active or archived, as "who am I" lists them. */
export const OwnedCompaniesContext = createContext<readonly string[]>([]);

export function useSignedInUser(): User {
  const user = useContext(SignedInUserContext);
  if (user === null) throw new Error("useSignedInUser is only available on signed-in pages");
  return user;
}

/**
 * Whether the signed-in User may archive and restore this Company's records (the same rule the API
 * enforces, ADR 0006): an Admin everywhere, a Member at a Company they own.
 */
export function useMayArchiveAt(companyId: string): boolean {
  const user = useSignedInUser();
  const owned = useContext(OwnedCompaniesContext);
  return roleIncludes(user.role, ARCHIVE_ROLE) || owned.includes(companyId);
}

/**
 * Whether the signed-in User gets the Archived view: an Admin, or a Member who owns at least one
 * Company, archived or not. The API lists only what each of them may see there.
 */
export function mayUseArchivedView(user: User, ownedCompanyIds: readonly string[]): boolean {
  return roleIncludes(user.role, ARCHIVE_ROLE) || ownedCompanyIds.length > 0;
}

export function useMayUseArchivedView(): boolean {
  return mayUseArchivedView(useSignedInUser(), useContext(OwnedCompaniesContext));
}

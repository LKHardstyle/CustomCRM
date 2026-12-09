import { ARCHIVE_ROLE, roleIncludes, type User } from "@customcrm/shared";
import { createContext, useContext } from "react";

/** The signed-in User, provided by the signed-in layout to every page inside it. */
export const SignedInUserContext = createContext<User | null>(null);

export function useSignedInUser(): User {
  const user = useContext(SignedInUserContext);
  if (user === null) throw new Error("useSignedInUser is only available on signed-in pages");
  return user;
}

/**
 * Whether the signed-in User may archive, see archived records and restore them (the same rule
 * the API enforces).
 */
export function useCanArchive(): boolean {
  return roleIncludes(useSignedInUser().role, ARCHIVE_ROLE);
}

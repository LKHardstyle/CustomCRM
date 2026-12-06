import type { User } from "@customcrm/shared";
import { createContext, useContext } from "react";

/** The signed-in User, provided by the signed-in layout to every page inside it. */
export const SignedInUserContext = createContext<User | null>(null);

export function useSignedInUser(): User {
  const user = useContext(SignedInUserContext);
  if (user === null) throw new Error("useSignedInUser is only available on signed-in pages");
  return user;
}

/** Archiving can't easily be undone, so only Admins may do it. */
export function useCanArchive(): boolean {
  return useSignedInUser().role === "admin";
}

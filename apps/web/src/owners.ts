import {
  hasAdminPowersEverywhere,
  type Company,
  type CompanyOwner,
  type User,
} from "@customcrm/shared";

/** An Owner's name, marked if they no longer have access. */
export function ownerName(owner: Pick<CompanyOwner, "displayName" | "deactivated">): string {
  return owner.deactivated ? `${owner.displayName} (no longer has access)` : owner.displayName;
}

/** A Company's Owners as one line of names, or "" if it has none. */
export function ownerNames(owners: readonly CompanyOwner[]): string {
  return owners.map(ownerName).join(", ");
}

/**
 * Whether this User may choose the Owners of this Company, or of a new one (the same rule the API
 * enforces, ADR 0006): an Admin always, a Member when creating one or when they are an Owner.
 */
export function mayChangeOwners(user: User, company: Company | undefined): boolean {
  if (hasAdminPowersEverywhere(user.role) || company === undefined) return true;
  return company.owners.some((owner) => owner.id === user.id);
}

import type { QueryClient } from "@tanstack/react-query";

/**
 * Marks every query under these first keys stale, so that what is on screen is fetched again
 * (`["history"]` covers every record's History).
 */
export async function invalidate(queryClient: QueryClient, keys: readonly string[]): Promise<void> {
  await Promise.all(keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
}

/**
 * What entering, editing or ending a Contract changes: the Contracts, the History of the Contract
 * and of its Company, and the Company's Relationships.
 */
export const CONTRACT_CHANGED = ["contracts", "history", "company"] as const;

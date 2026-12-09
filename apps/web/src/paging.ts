/** Records loaded at a time by lists that load older ones on request; the API allows up to 100. */
export const PAGE_SIZE = 50;

/**
 * The offset of the next page of a list loaded page by page, or undefined once every record is
 * loaded (or the API has nothing more to give).
 */
export function nextOffset(
  last: { items: readonly unknown[]; total: number },
  pages: readonly { items: readonly unknown[] }[],
): number | undefined {
  const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
  return loaded < last.total && last.items.length > 0 ? loaded : undefined;
}

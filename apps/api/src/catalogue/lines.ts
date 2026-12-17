import { lineAmount, totals, type HistoryChange } from "@customcrm/shared";
import type { FieldErrors } from "../http/errors.ts";

/*
 * What Product lines (Deals and sales Contracts, `product-lines.ts`) and Supply lines (supplier
 * Contracts, `contracts/supply-lines.ts`) have in common: one line per Product or Supply, each with
 * a quantity and a price, compared, totalled and written to History the same way.
 */

/**
 * Adds a problem at `/lines` to `errors` if these lines together are worth more than the CRM can
 * count: amounts travel as JSON numbers, so nothing can be worth more than they count exactly.
 */
export function checkCountable(
  lines: readonly { price: number; quantity: number }[],
  errors: FieldErrors[number][],
): void {
  const { subtotal } = totals(
    lines.map((line) => lineAmount(line.price, String(line.quantity))),
    null,
  );
  if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    errors.push({ path: "/lines", message: "These lines are worth more than the CRM can count." });
  }
}

/** Whether the lines sent are the same as those there are, in the same order (`same` per line). */
export function sameInOrder<Sent, Current>(
  sent: readonly Sent[],
  current: readonly Current[],
  same: (sent: Sent, current: Current) => boolean,
): boolean {
  return (
    sent.length === current.length &&
    sent.every((line, index) => {
      const there = current[index];
      return there !== undefined && same(line, there);
    })
  );
}

/**
 * The History changes between two sets of lines, under `field`: each line removed, added, or
 * written differently (`text`) is a change of its own. Lines are matched by `key`, their Product
 * or Supply.
 */
export function lineHistory<Line>(
  field: string,
  before: readonly Line[],
  after: readonly Line[],
  key: (line: Line) => string,
  text: (line: Line) => string,
): HistoryChange[] {
  return [
    ...before
      .filter((line) => !after.some((other) => key(other) === key(line)))
      .map((line) => ({ field, old: text(line), new: null })),
    ...after.flatMap((line): HistoryChange[] => {
      const was = before.find((other) => key(other) === key(line));
      if (was === undefined) return [{ field, old: null, new: text(line) }];
      const [old, now] = [text(was), text(line)];
      return old === now ? [] : [{ field, old, new: now }];
    }),
  ];
}

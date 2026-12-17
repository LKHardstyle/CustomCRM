import { lineAmount, totals, type HistoryChange, type SupplyLine } from "@customcrm/shared";
import type { Transaction } from "kysely";
import type { Database } from "../db/database.ts";
import type { FieldErrors } from "../http/errors.ts";

/*
 * Supply lines, as supplier Contracts have them: one per Supply, each with a quantity and the price
 * agreed with that Supplier. Unlike a Product line's, the price is sent with the line and may change
 * while the Contract runs.
 */

/** A line as it is sent and stored: a Supply, a quantity and its price. */
export interface SupplyLineInput {
  supplyId: string;
  quantity: number;
  price: number;
}

/**
 * Checks the Supplies of these lines, adding a problem at each line whose Supply doesn't exist to
 * `errors`, and one at `/lines` if together they are worth more than the CRM can count. Locks the
 * Supplies it reads until the change is made.
 */
export async function checkSupplyLines(
  trx: Transaction<Database>,
  lines: readonly SupplyLineInput[],
  errors: FieldErrors[number][],
): Promise<void> {
  const found =
    lines.length === 0
      ? []
      : await trx
          .selectFrom("supplies")
          .select("id")
          .where(
            "id",
            "in",
            lines.map((line) => line.supplyId),
          )
          // One merged into another is no Supply any more.
          .where("merged_into", "is", null)
          .forShare()
          .execute();
  const before = errors.length;
  lines.forEach((line, index) => {
    if (!found.some((row) => row.id === line.supplyId)) {
      errors.push({
        path: `/lines/${String(index)}/supplyId`,
        message: "There is no such Supply.",
      });
    }
  });
  // Amounts travel as JSON numbers, so nothing can be worth more than they count exactly.
  if (errors.length === before) {
    const { subtotal } = totals(
      lines.map((line) => lineAmount(line.price, String(line.quantity))),
      null,
    );
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      errors.push({
        path: "/lines",
        message: "These lines are worth more than the CRM can count.",
      });
    }
  }
}

/** Whether these lines are the same as those there are, in the same order, at the same prices. */
export function sameSupplyLines(
  lines: readonly SupplyLineInput[],
  current: readonly SupplyLine[],
): boolean {
  return (
    lines.length === current.length &&
    lines.every((line, index) => {
      const there = current[index];
      return (
        there?.supply.id === line.supplyId &&
        there.quantity === line.quantity &&
        there.price === line.price
      );
    })
  );
}

/** "Printer paper × 10 at 450": a line as History names it, its price in the minor unit. */
export function supplyLineText(
  line: Pick<SupplyLine, "quantity" | "price"> & { supply: Pick<SupplyLine["supply"], "name"> },
): string {
  return `${line.supply.name} × ${String(line.quantity)} at ${String(line.price)}`;
}

/**
 * The History changes between two sets of Supply lines: each line removed, added, or given another
 * quantity or price is a change of its own (`supplies`, as `supplyLineText` writes it), so a price
 * changed keeps the old one in History.
 */
export function supplyLineChanges(
  before: readonly SupplyLine[],
  after: readonly SupplyLine[],
): HistoryChange[] {
  return [
    ...before
      .filter((line) => !after.some((other) => other.supply.id === line.supply.id))
      .map((line) => ({ field: "supplies", old: supplyLineText(line), new: null })),
    ...after.flatMap((line): HistoryChange[] => {
      const was = before.find((other) => other.supply.id === line.supply.id);
      if (was === undefined) return [{ field: "supplies", old: null, new: supplyLineText(line) }];
      const [old, now] = [supplyLineText(was), supplyLineText(line)];
      return old === now ? [] : [{ field: "supplies", old, new: now }];
    }),
  ];
}

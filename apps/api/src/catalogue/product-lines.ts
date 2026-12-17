import {
  lineAmount,
  totals,
  type ProductLine,
  type Discount,
  type HistoryChange,
} from "@customcrm/shared";
import type { Transaction } from "kysely";
import type { Database } from "../db/database.ts";
import type { FieldErrors } from "../http/errors.ts";

/*
 * Product lines, as Deals and sales Contracts have them: one per Product, each with a quantity and
 * the price its Product had when the line was added, and an optional Discount on the whole.
 */

/** A line as it is sent: a Product and a quantity. */
export interface ProductLineInput {
  productId: string;
  quantity: number;
}

/** A line as it is stored: its Product, quantity and the price it keeps. */
export interface PricedLine extends ProductLineInput {
  price: number;
}

/**
 * Checks the lines being given to a Deal or Contract, adding a problem at each offending line to
 * `errors`: a Product that doesn't exist, or one retired that isn't already on it. Locks the
 * Products it reads until the change is made, so none can be retired in between. Returns the lines
 * with the price each keeps: a Product already on it (in `kept`, its line's price by Product) keeps
 * its line's price, any other takes its current price.
 */
export async function priceLines(
  trx: Transaction<Database>,
  lines: readonly ProductLineInput[],
  kept: ReadonlyMap<string, number>,
  errors: FieldErrors[number][],
): Promise<PricedLine[]> {
  const products =
    lines.length === 0
      ? []
      : await trx
          .selectFrom("products")
          .select(["id", "name", "price", "retired_at"])
          .where(
            "id",
            "in",
            lines.map((line) => line.productId),
          )
          .forShare()
          .execute();
  const byId = new Map(products.map((row) => [row.id, row]));
  const priced: PricedLine[] = [];
  const before = errors.length;
  lines.forEach((line, index) => {
    const path = `/lines/${String(index)}/productId`;
    const product = byId.get(line.productId);
    if (product === undefined) {
      errors.push({ path, message: "There is no such Product." });
      return;
    }
    const keptPrice = kept.get(line.productId);
    if (keptPrice === undefined && product.retired_at !== null) {
      errors.push({ path, message: `${product.name} has been retired.` });
      return;
    }
    priced.push({ ...line, price: keptPrice ?? product.price });
  });
  // Amounts travel as JSON numbers, so nothing can be worth more than they count exactly.
  if (errors.length === before) {
    const { subtotal } = totals(
      priced.map((line) => lineAmount(line.price, String(line.quantity))),
      null,
    );
    if (subtotal > BigInt(Number.MAX_SAFE_INTEGER)) {
      errors.push({
        path: "/lines",
        message: "These lines are worth more than the CRM can count.",
      });
    }
  }
  return priced;
}

/** Whether these lines are the same as those there are, in the same order. */
export function sameLines(
  lines: readonly ProductLineInput[],
  current: readonly ProductLine[],
): boolean {
  return (
    lines.length === current.length &&
    lines.every(
      (line, index) =>
        current[index]?.product.id === line.productId && current[index].quantity === line.quantity,
    )
  );
}

/** The Discount's columns: a percentage, an amount, or neither. */
export function discountColumns(discount: Discount | null): {
  discount_percent: string | null;
  discount_amount: number | null;
} {
  return {
    discount_percent: discount?.kind === "percent" ? String(discount.value) : null,
    discount_amount: discount?.kind === "amount" ? discount.value : null,
  };
}

/** The Discount its columns hold. */
export function discountOf(row: {
  discount_percent: string | null;
  discount_amount: number | null;
}): Discount | null {
  if (row.discount_percent !== null)
    return { kind: "percent", value: Number(row.discount_percent) };
  if (row.discount_amount !== null) return { kind: "amount", value: row.discount_amount };
  return null;
}

/** Whether two Discounts are the same. */
export function sameDiscount(a: Discount | null, b: Discount | null): boolean {
  return a === null ? b === null : a.kind === b?.kind && a.value === b.value;
}

/** "10%" for a percentage; the amount in the minor unit ("500") for an amount. */
export function discountText(discount: Discount | null): string | null {
  if (discount === null) return null;
  return discount.kind === "percent" ? `${String(discount.value)}%` : String(discount.value);
}

/** "Licence × 2.5": a line as History names it. */
function lineText(line: ProductLine): string {
  return `${line.product.name} × ${String(line.quantity)}`;
}

/**
 * The History changes between two sets of lines: each line removed, added or given another
 * quantity is a change of its own (`lines`, as `lineText` writes it).
 */
export function lineChanges(
  before: readonly ProductLine[],
  after: readonly ProductLine[],
): HistoryChange[] {
  return [
    ...before
      .filter((line) => !after.some((other) => other.product.id === line.product.id))
      .map((line) => ({ field: "lines", old: lineText(line), new: null })),
    ...after.flatMap((line): HistoryChange[] => {
      const was = before.find((other) => other.product.id === line.product.id);
      if (was === undefined) return [{ field: "lines", old: null, new: lineText(line) }];
      if (was.quantity !== line.quantity) {
        return [{ field: "lines", old: lineText(was), new: lineText(line) }];
      }
      return [];
    }),
  ];
}

/** A line as read back, with its amount, and the totals of lines and Discount. */
export function withTotals(
  rows: readonly {
    id: string;
    name: string;
    retired_at: Date | null;
    quantity: string;
    price: number;
  }[],
  discount: Discount | null,
): { lines: ProductLine[]; subtotal: number; discountAmount: number; total: number } {
  const amounts = rows.map((row) => lineAmount(row.price, row.quantity));
  const sums = totals(amounts, discount);
  return {
    lines: rows.map((row, index) => ({
      product: { id: row.id, name: row.name, retired: row.retired_at !== null },
      quantity: Number(row.quantity),
      price: row.price,
      amount: Number(amounts[index] ?? 0n),
    })),
    subtotal: Number(sums.subtotal),
    discountAmount: Number(sums.discountAmount),
    total: Number(sums.total),
  };
}

import type { Discount } from "./deals.ts";

/*
 * What a Deal is worth, on integers only, the same in the API (when a Deal is read) and in the web
 * app (as a User types): prices in the minor unit,
 * quantities in thousandths, percentages in hundredths. Never through floats.
 */

/** A decimal written as text ("2.5", "10.00") as an integer count of its smallest unit. */
function scaled(text: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (match === null) throw new Error(`Not a non-negative decimal: ${text}`);
  const [, whole = "", fraction = ""] = match;
  // Digits past `decimals` may only be zeros. Anchored at both ends, so linear on long input.
  if (!/^0*$/.test(fraction.slice(decimals))) {
    throw new Error(`More than ${String(decimals)} decimals: ${text}`);
  }
  return BigInt(whole + fraction.padEnd(decimals, "0").slice(0, decimals));
}

/** `numerator / denominator`, rounded half up; both non-negative. */
function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Price × quantity, rounded half up to the minor unit. `quantity` as text, up to 3 decimals. */
export function lineAmount(price: number, quantity: string): bigint {
  return roundHalfUp(BigInt(price) * scaled(quantity, 3), 1000n);
}

export interface Totals {
  subtotal: bigint;
  discountAmount: bigint;
  total: bigint;
}

/**
 * The sum of the lines' amounts, what the Discount takes off it (a percentage rounded half up, an
 * amount as it is), and what is left, never below zero.
 */
export function totals(amounts: readonly bigint[], discount: Discount | null): Totals {
  const subtotal = amounts.reduce((sum, amount) => sum + amount, 0n);
  const off =
    discount === null
      ? 0n
      : discount.kind === "amount"
        ? BigInt(discount.value)
        : roundHalfUp(subtotal * scaled(String(discount.value), 2), 10_000n);
  const discountAmount = off < subtotal ? off : subtotal;
  return { subtotal, discountAmount, total: subtotal - discountAmount };
}

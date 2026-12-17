import { PRICE_MAX } from "@customcrm/shared";

/*
 * Prices travel as integers in the minor unit of the CRM's one currency (cents for EUR). Users
 * read and type them in the major unit ("12.50").
 */

const formats = new Map<string, Intl.NumberFormat>();

function format(currency: string): Intl.NumberFormat {
  let found = formats.get(currency);
  if (found === undefined) {
    found = new Intl.NumberFormat("en-GB", { style: "currency", currency });
    formats.set(currency, found);
  }
  return found;
}

/** How many decimals the currency has: 2 for EUR, 0 for JPY. */
export function minorDigits(currency: string): number {
  return format(currency).resolvedOptions().maximumFractionDigits ?? 2;
}

/** "€499.00" for 49900 cents. */
export function formatPrice(minor: number, currency: string): string {
  return format(currency).format(minor / 10 ** minorDigits(currency));
}

/** "499.00" for 49900 cents, as a price field shows it to edit. */
export function priceInput(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  return (minor / 10 ** digits).toFixed(digits);
}

/**
 * A price typed in the major unit ("12.5" or "12,50"), in the minor unit, or why it can't be one.
 * Computed on the digits, never through floats.
 */
export function parsePrice(
  text: string,
  currency: string,
): { ok: true; minor: number } | { ok: false; message: string } {
  const digits = minorDigits(currency);
  const match = /^(\d+)(?:[.,](\d*))?$/.exec(text.trim());
  if (match === null) {
    return {
      ok: false,
      message: digits === 0 ? "Enter a price such as 12" : "Enter a price such as 12.50",
    };
  }
  const [, whole = "", fraction = ""] = match;
  if (fraction.length > digits) {
    return {
      ok: false,
      message:
        digits === 0
          ? `${currency} prices have no decimals`
          : `Use at most ${String(digits)} decimals`,
    };
  }
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  if (minor > PRICE_MAX) return { ok: false, message: "This price is too high" };
  return { ok: true, minor };
}

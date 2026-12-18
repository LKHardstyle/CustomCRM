import { QUANTITY_MAX, type Deal } from "@customcrm/shared";
import { formatDueDate } from "./follow-ups.ts";
import { formatPrice } from "./money.ts";

/*
 * Deals as the web app shows and reads them. Quantities and percentages are typed as text, and
 * read on their digits, so that "2,5" and "2.5" mean the same and nothing goes through a float
 * rounding.
 */

/** A decimal typed by a User ("2,5" or "2.5"), as text with a dot, or why it can't be one. */
function parseDecimal(
  text: string,
  decimals: number,
  example: string,
): { ok: true; text: string } | { ok: false; message: string } {
  const match = /^(\d+)(?:[.,](\d*))?$/.exec(text.trim());
  if (match === null) return { ok: false, message: `Enter a number such as ${example}` };
  const [, whole = "", fraction = ""] = match;
  if (fraction.length > decimals) {
    return { ok: false, message: `Use at most ${String(decimals)} decimals` };
  }
  return { ok: true, text: fraction === "" ? whole : `${whole}.${fraction}` };
}

/** A quantity typed by a User: positive, up to three decimals. */
export function parseQuantity(
  text: string,
): { ok: true; quantity: number; text: string } | { ok: false; message: string } {
  const parsed = parseDecimal(text, 3, "2.5");
  if (!parsed.ok) return parsed;
  const quantity = Number(parsed.text);
  if (quantity <= 0) return { ok: false, message: "Enter a quantity above 0" };
  if (quantity > QUANTITY_MAX) return { ok: false, message: "This quantity is too large" };
  return { ok: true, quantity, text: parsed.text };
}

/** A percentage typed by a User: more than 0, at most 100, up to two decimals. */
export function parsePercent(
  text: string,
): { ok: true; value: number } | { ok: false; message: string } {
  const parsed = parseDecimal(text, 2, "10");
  if (!parsed.ok) return parsed;
  const value = Number(parsed.text);
  if (value <= 0 || value > 100) return { ok: false, message: "Enter a percentage from 0 to 100" };
  return { ok: true, value };
}

/** A Deal's state in words. */
const STATE_LABELS: Partial<Record<string, string>> = { open: "Open", won: "Won", lost: "Lost" };

/** A value of a Deal's field as History stores it, in words; undefined for others. */
export function dealFieldValue(field: string, text: string, currency: string): string | undefined {
  switch (field) {
    case "expectedCloseDate":
      return formatDueDate(text);
    case "state":
      return STATE_LABELS[text];
    case "discount":
      // "12.5%" for a percentage, the amount in the minor unit for an amount.
      return text.endsWith("%") ? text : formatPrice(Number(text), currency);
    default:
      return undefined;
  }
}

/** The day of a moment in the viewer's time zone, such as "9 Dec 2026". */
const localDay = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

/** Where a Deal stands: its Stage while open, then who won or lost it and on which day. */
export function dealStanding(deal: Pick<Deal, "stage" | "state" | "decided">): string {
  if (deal.stage !== null) return deal.stage.name;
  const outcome = deal.state === "won" ? "Won" : "Lost";
  if (deal.decided === null) return outcome;
  const by = deal.decided.by;
  const who = by.deactivated ? `${by.displayName} (no longer has access)` : by.displayName;
  return `${outcome} by ${who} on ${localDay.format(new Date(deal.decided.at))}`;
}

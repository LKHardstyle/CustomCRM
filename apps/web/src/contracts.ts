import type { Contract, ContractTerm, HistoryPage, SupplyLine } from "@customcrm/shared";
import { dealFieldValue } from "./deals.ts";
import { formatDueDate } from "./follow-ups.ts";
import { formatPrice } from "./money.ts";

/* Contracts as the web app shows them. */

export const TERM_LABELS: Record<ContractTerm, string> = {
  ongoing: "Ongoing",
  "one-time": "One-time",
};

export const KIND_LABELS: Record<Contract["kind"], string> = {
  sales: "Sales",
  supplier: "Supplier",
  partnership: "Partnership",
};

/** The title of the dialog, and its form, that enters a Contract or edits one (`editing`). */
export function contractDialogTitle(editing: Contract | undefined): string {
  return editing === undefined ? "Enter contract" : "Edit Contract";
}

/**
 * "Ongoing sales Contract from 1 Mar 2025", "Partnership Contract from 1 Feb 2026": a Contract as
 * its list names it.
 */
export function contractHeading(contract: Contract): string {
  const from = formatDueDate(contract.startDate);
  return contract.kind === "partnership"
    ? `Partnership Contract from ${from}`
    : `${TERM_LABELS[contract.term]} ${contract.kind} Contract from ${from}`;
}

/**
 * " × 10 box at €4.50": a supplier Contract's line, with its unit and price, as it follows the
 * Supply's name ("Printer paper × 10 box at €4.50").
 */
export function supplyLineTerms(line: SupplyLine, currency: string): string {
  return ` × ${String(line.quantity)} ${line.supply.unit} at ${formatPrice(line.price, currency)}`;
}

/** "Sales Contract from 15 Jan 2026": a Contract as the History names it as a cause. */
export function causeContractName(contract: HistoryPage["causes"]["contracts"][string]): string {
  return `${KIND_LABELS[contract.kind]} Contract from ${formatDueDate(contract.startDate)}`;
}

/** A value of a Contract's field as History stores it, in words; undefined for others. */
export function contractFieldValue(
  field: string,
  text: string,
  currency: string,
): string | undefined {
  switch (field) {
    case "kind":
      return text === "sales" || text === "supplier" || text === "partnership"
        ? KIND_LABELS[text]
        : undefined;
    case "supplies": {
      // "Printer paper × 10 at 450": the price in the minor unit, shown in the currency.
      const match = /^(.* × [\d.]+) at (\d+)$/.exec(text);
      return match === null
        ? undefined
        : `${match[1] ?? ""} at ${formatPrice(Number(match[2]), currency)}`;
    }
    case "term":
      return text === "ongoing" || text === "one-time" ? TERM_LABELS[text] : undefined;
    case "startDate":
    case "runsUntil":
    case "endDate":
      return formatDueDate(text);
    case "discount":
      return dealFieldValue(field, text, currency);
    default:
      return undefined;
  }
}

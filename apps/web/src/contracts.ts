import type { Contract, ContractTerm, HistoryPage } from "@customcrm/shared";
import { dealFieldValue } from "./deals.ts";
import { formatDueDate } from "./follow-ups.ts";

/* Contracts as the web app shows them. */

export const TERM_LABELS: Record<ContractTerm, string> = {
  ongoing: "Ongoing",
  "one-time": "One-time",
};

/**
 * "Ongoing sales Contract from 1 Mar 2025", "Partnership Contract from 1 Feb 2026": a Contract as
 * its list names it.
 */
export function contractHeading(contract: Contract): string {
  const from = formatDueDate(contract.startDate);
  return contract.kind === "sales"
    ? `${TERM_LABELS[contract.term]} sales Contract from ${from}`
    : `Partnership Contract from ${from}`;
}

const KIND_NAMES: Record<HistoryPage["causes"]["contracts"][string]["kind"], string> = {
  sales: "Sales",
  supplier: "Supplier",
  partnership: "Partnership",
};

/** "Sales Contract from 15 Jan 2026": a Contract as the History names it as a cause. */
export function causeContractName(contract: HistoryPage["causes"]["contracts"][string]): string {
  return `${KIND_NAMES[contract.kind]} Contract from ${formatDueDate(contract.startDate)}`;
}

/** A value of a Contract's field as History stores it, in words; undefined for others. */
export function contractFieldValue(
  field: string,
  text: string,
  currency: string,
): string | undefined {
  switch (field) {
    case "kind":
      return text === "sales" ? "Sales" : text === "partnership" ? "Partnership" : undefined;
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

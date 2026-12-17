import { z } from "zod";
import { currencySchema } from "./catalogue.ts";
import { archiveSchema, idSchema, versionSchema } from "./contacts.ts";
import {
  amountSchema,
  dealLineSchema,
  discountSchema,
  productLinesSchema,
  type DealQuery,
} from "./deals.ts";
import { calendarDateSchema } from "./follow-ups.ts";
import { historyQuerySchema, type HistoryQuery } from "./history.ts";

/*
 * Contracts (see GLOSSARY.md, Contract): agreements between the Team and one Company. A sales
 * Contract sells Products; winning a Deal creates one, and one is entered by hand for a Company
 * that bought before Deals existed.
 * Supplier and partnership Contracts come with later tickets. Money is in the minor unit of the
 * CRM's one currency, never in floats.
 */

/**
 * How a sales or supplier Contract runs: `ongoing` until its last line is removed, or `one-time`,
 * a single purchase that counts as running for the one-time period after its start date.
 */
export const contractTermSchema = z.enum(["ongoing", "one-time"]);
export type ContractTerm = z.infer<typeof contractTermSchema>;

/**
 * Enters a sales Contract by hand at an active Company: its term, start date, one or more lines
 * and an optional Discount. The Products must be active; the API checks that. Only the Company's
 * current Owners and Admins may.
 */
export const salesContractCreateSchema = z.strictObject({
  kind: z.literal("sales"),
  term: contractTermSchema,
  startDate: calendarDateSchema,
  lines: productLinesSchema.min(1),
  discount: discountSchema.nullable().optional(),
});

/** Enters a Contract by hand. Only sales Contracts so far. */
export const contractCreateSchema = z.discriminatedUnion("kind", [salesContractCreateSchema]);
/** What a client sends. */
export type ContractCreate = z.input<typeof contractCreateSchema>;
/** What the server works with after validation and normalisation. */
export type ContractCreateData = z.output<typeof contractCreateSchema>;

/**
 * Edits a running Contract: its start date, its lines and its Discount. Fields left out stay as
 * they are; `discount: null` removes the Discount; `lines` replaces every line. A Product already
 * on it keeps its line's price and may stay though it has been retired; one added takes its current
 * price. No lines ends an ongoing Contract that day; a one-time Contract keeps at least one.
 */
export const contractUpdateSchema = z.strictObject({
  version: versionSchema,
  startDate: calendarDateSchema.optional(),
  lines: productLinesSchema.optional(),
  discount: discountSchema.nullable().optional(),
});
/** What a client sends. */
export type ContractUpdate = z.input<typeof contractUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type ContractUpdateData = z.output<typeof contractUpdateSchema>;

/**
 * Wins an open Deal as a whole, at the `version` the client loaded, into a sales Contract with the
 * Deal's lines, prices and Discount: `term` says whether that Contract is ongoing or one-time, and
 * it starts on `startDate`, the server's today if left out. Remove the lines the Company didn't
 * take first. Only the Company's current Owners and Admins may; a won Deal is never reopened.
 */
export const dealWinSchema = z.strictObject({
  version: versionSchema,
  term: contractTermSchema,
  startDate: calendarDateSchema.optional(),
});
/** What a client sends. */
export type DealWin = z.input<typeof dealWinSchema>;
/** What the server works with after validation and normalisation. */
export type DealWinData = z.output<typeof dealWinSchema>;

/** A User as a Contract names them. A Deactivated one stays named, marked as such. */
const contractUserSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});

export const salesContractSchema = z.object({
  id: idSchema,
  /** The Company it is with. It never changes. */
  company: z.object({ id: idSchema, name: z.string() }),
  kind: z.literal("sales"),
  term: contractTermSchema,
  startDate: calendarDateSchema,
  /** The day an ongoing Contract ended (its last line removed); it doesn't run on that day. */
  endDate: calendarDateSchema.nullable(),
  /** The last day a one-time Contract runs; null for an ongoing one. */
  runsUntil: calendarDateSchema.nullable(),
  /** Whether it is running on the server's today, and so counts for the Relationships. */
  running: z.boolean(),
  /** The Deal it was won from; null for one entered by hand. */
  deal: z.object({ id: idSchema, title: z.string() }).nullable(),
  /** In the order they were sent. A line's price is the Product's when the line was added. */
  lines: z.array(dealLineSchema),
  discount: discountSchema.nullable(),
  /** The currency every amount is in (ISO 4217), in its minor unit. */
  currency: currencySchema,
  /** The sum of the lines' amounts. */
  subtotal: amountSchema,
  /** What the Discount takes off, rounded half up, never more than the subtotal. */
  discountAmount: amountSchema,
  /** The subtotal minus the Discount, never below zero. */
  total: amountSchema,
  createdBy: contractUserSchema,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type SalesContract = z.infer<typeof salesContractSchema>;

/** A Contract of any kind. Only sales Contracts so far. */
export const contractSchema = z.discriminatedUnion("kind", [salesContractSchema]);
export type Contract = z.infer<typeof contractSchema>;

export const contractPageSchema = z.object({
  /** Newest start date first. */
  items: z.array(contractSchema),
  total: z.number().int().min(0),
});
export type ContractPage = z.infer<typeof contractPageSchema>;

/** A page of a Company's Contracts, newest start date first. */
export const contractQuerySchema = historyQuerySchema;
/** What a client sends (as query-string parameters). */
export type ContractQuery = DealQuery;
export type ContractQueryData = z.output<typeof contractQuerySchema>;

// ---------- Archiving ----------

/**
 * Archives a Contract of any kind on its own, or restores it: `version` and an optional Note. Only
 * Admins and the Owners of its Company may.
 */
export const contractArchiveSchema = archiveSchema;
/** What a client sends. */
export type ContractArchive = z.input<typeof contractArchiveSchema>;
/** What the server works with after validation and normalisation. */
export type ContractArchiveData = z.output<typeof contractArchiveSchema>;

/**
 * What the Archived view adds to a Contract: whether its Company is archived, when it was archived,
 * and whether that was along with its Company. While its Company is archived it can't be restored
 * on its own: restoring the Company restores those archived along with it.
 */
const archivedFields = {
  company: z.object({ id: idSchema, name: z.string(), archived: z.boolean() }),
  archivedAt: z.iso.datetime({ offset: true }),
  /** Archived along with its Company (true) or on its own (false). */
  archivedAlongWithCompany: z.boolean(),
};

/** An archived Contract, as the Archived view lists it. Each kind of Contract adds its own. */
export const archivedContractSchema = z.discriminatedUnion("kind", [
  salesContractSchema.extend(archivedFields),
]);
export type ArchivedContract = z.infer<typeof archivedContractSchema>;

export const archivedContractPageSchema = z.object({
  /** Most recently archived first. */
  items: z.array(archivedContractSchema),
  total: z.number().int().min(0),
});
export type ArchivedContractPage = z.infer<typeof archivedContractPageSchema>;

/** A page of the Archived view's Contracts, most recently archived first. */
export const archivedContractQuerySchema = historyQuerySchema;
/** What a client sends (as query-string parameters). */
export type ArchivedContractQuery = HistoryQuery;
export type ArchivedContractQueryData = z.output<typeof archivedContractQuerySchema>;

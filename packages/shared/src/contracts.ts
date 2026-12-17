import { z } from "zod";
import { currencySchema, priceSchema } from "./catalogue.ts";
import { archiveSchema, idSchema, versionSchema } from "./contacts.ts";
import {
  amountSchema,
  DEAL_LINES_MAX,
  productLineSchema,
  discountSchema,
  productLinesSchema,
  quantitySchema,
  type DealQuery,
} from "./deals.ts";
import { calendarDateSchema } from "./follow-ups.ts";
import { historyQuerySchema, type HistoryQuery } from "./history.ts";

/*
 * Contracts (see GLOSSARY.md, Contract): agreements between the Team and one Company. A sales
 * Contract sells Products; winning a Deal creates one, and one is entered by hand for a Company
 * that bought before Deals existed. A supplier Contract lists the Supplies the Team buys from a
 * Supplier, each at the price agreed with it. A partnership Contract records what a partnership
 * with a Company is about and accomplishes; it has no lines. Money is in the minor unit of the CRM's one currency, never in floats.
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

/** The most characters a partnership Contract's `about` or `accomplishes` may have. */
export const PARTNERSHIP_TEXT_MAX_LENGTH = 2000;

/** What a partnership is about, or what it accomplishes: required, trimmed. */
const partnershipTextSchema = z.string().trim().min(1).max(PARTNERSHIP_TEXT_MAX_LENGTH);

/**
 * Enters a partnership Contract at an active Company: its start date, what the partnership is
 * about and what it accomplishes. It has no lines and no Discount, and runs until it is ended by
 * hand. Only the Company's current Owners and Admins may.
 */
export const partnershipContractCreateSchema = z.strictObject({
  kind: z.literal("partnership"),
  startDate: calendarDateSchema,
  about: partnershipTextSchema,
  accomplishes: partnershipTextSchema,
});

/**
 * Adds a message at `path` of each line after the first that names what an earlier line already
 * names (`key` of the line), so that each Product or Supply is on one line only.
 */
function oneLineEach<Line>(
  key: (line: Line) => string | undefined,
  field: string,
  message: string,
): (lines: Line[], ctx: z.RefinementCtx) => void {
  return (lines, ctx) => {
    const seen = new Set<string>();
    lines.forEach((line, index) => {
      const value = key(line);
      if (value === undefined) return;
      if (seen.has(value)) ctx.addIssue({ code: "custom", path: [index, field], message });
      seen.add(value);
    });
  };
}

const ON_ANOTHER_SUPPLY_LINE = "This Supply is already on another line; change that line instead.";

/**
 * The lines of a supplier Contract, one per Supply: the Supply, a quantity and the price agreed
 * with that Supplier, which Owners and Admins may change while the Contract runs. At most
 * `DEAL_LINES_MAX` of them.
 */
export const supplyLinesSchema = z
  .array(z.strictObject({ supplyId: idSchema, quantity: quantitySchema, price: priceSchema }))
  .max(DEAL_LINES_MAX)
  .superRefine(oneLineEach((line) => line.supplyId, "supplyId", ON_ANOTHER_SUPPLY_LINE));

/**
 * Enters a supplier Contract at an active Company: its term, start date, one or more Supply lines
 * and an optional Discount. Only the Company's current Owners and Admins may.
 */
export const supplierContractCreateSchema = z.strictObject({
  kind: z.literal("supplier"),
  term: contractTermSchema,
  startDate: calendarDateSchema,
  lines: supplyLinesSchema.min(1),
  discount: discountSchema.nullable().optional(),
});

/** Enters a Contract by hand: a sales, supplier or partnership Contract. */
export const contractCreateSchema = z.discriminatedUnion("kind", [
  salesContractCreateSchema,
  supplierContractCreateSchema,
  partnershipContractCreateSchema,
]);
/** What a client sends. */
export type ContractCreate = z.input<typeof contractCreateSchema>;
/** What the server works with after validation and normalisation. */
export type ContractCreateData = z.output<typeof contractCreateSchema>;

/**
 * A line as an edit sends it: on a sales Contract a Product and a quantity, on a supplier Contract
 * a Supply, a quantity and its price. The API checks that the lines suit the Contract's kind.
 */
const contractLineUpdateSchema = z
  .strictObject({
    productId: idSchema.optional(),
    supplyId: idSchema.optional(),
    quantity: quantitySchema,
    price: priceSchema.optional(),
  })
  .superRefine((line, ctx) => {
    if ((line.productId === undefined) === (line.supplyId === undefined)) {
      ctx.addIssue({ code: "custom", path: [], message: "Name either a Product or a Supply." });
    } else if (line.supplyId !== undefined && line.price === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["price"],
        message: "Give the price agreed with the Supplier.",
      });
    }
  });

/**
 * Edits a Contract that hasn't ended: its start date; a sales or supplier Contract's lines and
 * Discount; a partnership Contract's `about` and `accomplishes`. A field of another kind is refused.
 * Fields left out stay as they are; `discount: null` removes the Discount; `lines` replaces every
 * line. On a sales Contract a Product already on it keeps its line's price and may stay though it
 * has been retired; one added takes its current price. On a supplier Contract each line carries its
 * price, which may change. No lines ends an ongoing Contract that day; a one-time Contract keeps at
 * least one.
 */
export const contractUpdateSchema = z.strictObject({
  version: versionSchema,
  startDate: calendarDateSchema.optional(),
  /** Sales and supplier Contracts only. */
  lines: z
    .array(contractLineUpdateSchema)
    .max(DEAL_LINES_MAX)
    .superRefine(
      oneLineEach(
        (line) => line.productId,
        "productId",
        "This Product is already on another line; change that line's quantity.",
      ),
    )
    .superRefine(oneLineEach((line) => line.supplyId, "supplyId", ON_ANOTHER_SUPPLY_LINE))
    .optional(),
  /** Sales and supplier Contracts only. */
  discount: discountSchema.nullable().optional(),
  /** Partnership Contracts only. */
  about: partnershipTextSchema.optional(),
  /** Partnership Contracts only. */
  accomplishes: partnershipTextSchema.optional(),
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

/**
 * Ends a partnership Contract by hand on `endDate`, a day no earlier than its start date and no
 * later than the server's today. It doesn't run on that day. Only the Company's current Owners and
 * Admins may.
 */
export const contractEndSchema = z.strictObject({
  version: versionSchema,
  endDate: calendarDateSchema,
});
/** What a client sends. */
export type ContractEnd = z.input<typeof contractEndSchema>;
/** What the server works with after validation. */
export type ContractEndData = z.output<typeof contractEndSchema>;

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
  lines: z.array(productLineSchema),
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

export const supplyLineSchema = z.object({
  supply: z.object({
    id: idSchema,
    /** Its primary name. */
    name: z.string(),
    unit: z.string(),
  }),
  quantity: quantitySchema,
  /** The price agreed with the Supplier, per unit. */
  price: priceSchema,
  /** Price × quantity, rounded half up to the minor unit. */
  amount: amountSchema,
});
export type SupplyLine = z.infer<typeof supplyLineSchema>;

export const supplierContractSchema = salesContractSchema.extend({
  kind: z.literal("supplier"),
  /** In the order they were sent, each with the price agreed with the Supplier. */
  lines: z.array(supplyLineSchema),
});
export type SupplierContract = z.infer<typeof supplierContractSchema>;

export const partnershipContractSchema = z.object({
  id: idSchema,
  /** The Company it is with. It never changes. */
  company: z.object({ id: idSchema, name: z.string() }),
  kind: z.literal("partnership"),
  startDate: calendarDateSchema,
  /** The day a User ended it; it doesn't run on that day. */
  endDate: calendarDateSchema.nullable(),
  /** Whether it is running on the server's today, and so makes the Company a Partner. */
  running: z.boolean(),
  /** What the partnership is about. */
  about: z.string(),
  /** What the partnership accomplishes. */
  accomplishes: z.string(),
  createdBy: contractUserSchema,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type PartnershipContract = z.infer<typeof partnershipContractSchema>;

/** A Contract of any kind: sales, supplier or partnership. */
export const contractSchema = z.discriminatedUnion("kind", [
  salesContractSchema,
  supplierContractSchema,
  partnershipContractSchema,
]);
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

/** An archived Contract of any kind, as the Archived view lists it. */
export const archivedContractSchema = z.discriminatedUnion("kind", [
  salesContractSchema.extend(archivedFields),
  supplierContractSchema.extend(archivedFields),
  partnershipContractSchema.extend(archivedFields),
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

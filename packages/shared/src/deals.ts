import { z } from "zod";
import { currencySchema, PRICE_MAX, priceSchema } from "./catalogue.ts";
import { archiveSchema, idSchema, versionSchema } from "./contacts.ts";
import { calendarDateSchema } from "./follow-ups.ts";
import { historyQuerySchema, type HistoryQuery } from "./history.ts";

/*
 * Deals (see GLOSSARY.md, Deal): attempts by the Team to sell one or more Products to one Company.
 * An open Deal stands in a Stage. Money is in the minor unit of the CRM's one currency (cents),
 * never in floats.
 */

export const DEAL_TITLE_MAX_LENGTH = 200;
/** How many lines a Deal can have. */
export const DEAL_LINES_MAX = 100;
/** The largest quantity a line can have (the database stores it as numeric(12, 3)). */
export const QUANTITY_MAX = 999_999_999.999;

/**
 * Whether a number is written with at most this many decimals (`2.5`, not `2.5000001`). The sign
 * is left to the other checks, so that a negative number is refused once, not twice.
 */
const hasDecimals = (value: number, decimals: number): boolean =>
  new RegExp(`^-?\\d+(\\.\\d{1,${String(decimals)}})?$`).test(String(value));

/** A positive quantity with up to three decimals, such as 2.5 (kg). */
export const quantitySchema = z
  .number()
  .positive()
  .max(QUANTITY_MAX)
  .refine((value) => hasDecimals(value, 3), { error: "Use at most 3 decimals" });

/**
 * What is taken off a total, never below zero: a percentage (more than 0, at most 100, up to two
 * decimals) or an amount in the minor unit. A percentage stays a percentage and an amount the same
 * amount when the lines change.
 */
export const discountSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("percent"),
    value: z
      .number()
      .positive()
      .max(100)
      .refine((value) => hasDecimals(value, 2), { error: "Use at most 2 decimals" }),
  }),
  z.strictObject({ kind: z.literal("amount"), value: z.number().int().min(1).max(PRICE_MAX) }),
]);
export type Discount = z.infer<typeof discountSchema>;

const titleSchema = z.string().trim().min(1).max(DEAL_TITLE_MAX_LENGTH);

/**
 * The lines of a Deal or sales Contract, one per Product: the Product and a quantity, at most
 * `DEAL_LINES_MAX` of them. A line keeps the price its Product had when the line was added; a
 * Product already on it keeps its price however the Product's price changes, and is added anew
 * (at its current price) only after being removed.
 */
export const productLinesSchema = z
  .array(z.strictObject({ productId: idSchema, quantity: quantitySchema }))
  .max(DEAL_LINES_MAX)
  .superRefine((lines, ctx) => {
    const seen = new Set<string>();
    lines.forEach((line, index) => {
      if (seen.has(line.productId)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "productId"],
          message: "This Product is already on another line; change that line's quantity.",
        });
      }
      seen.add(line.productId);
    });
  });

/** A Deal's lines: one or more. */
const linesSchema = productLinesSchema.min(1);

/** The Users a Deal is for: one or more, each named once. */
const userIdsSchema = z
  .array(idSchema)
  .min(1)
  .transform((values) => [...new Set(values)]);

/**
 * Opens a Deal at an active Company. The Users must be active and the Products active; the API
 * checks those. Left out, the Users are the User opening it and the Stage is the first one.
 */
export const dealCreateSchema = z.strictObject({
  title: titleSchema,
  expectedCloseDate: calendarDateSchema,
  userIds: userIdsSchema.optional(),
  stageId: idSchema.optional(),
  lines: linesSchema,
  discount: discountSchema.nullable().optional(),
});
/** What a client sends. */
export type DealCreate = z.input<typeof dealCreateSchema>;
/** What the server works with after validation and normalisation. */
export type DealCreateData = z.output<typeof dealCreateSchema>;

/**
 * Edits an open Deal, everything but its Company, or moves it to another Stage, forwards or back.
 * Fields left out stay as they are; `discount: null` removes the Discount; `lines` replaces every
 * line. Users and Products already on it may stay though they have been Deactivated or retired.
 */
export const dealUpdateSchema = z.strictObject({
  version: versionSchema,
  title: titleSchema.optional(),
  expectedCloseDate: calendarDateSchema.optional(),
  userIds: userIdsSchema.optional(),
  stageId: idSchema.optional(),
  lines: linesSchema.optional(),
  discount: discountSchema.nullable().optional(),
});
/** What a client sends. */
export type DealUpdate = z.input<typeof dealUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type DealUpdateData = z.output<typeof dealUpdateSchema>;

/**
 * Loses an open Deal, at the `version` the client loaded. Only the Company's current Owners and
 * Admins may; a won or lost Deal is never decided again.
 */
export const dealLoseSchema = z.strictObject({ version: versionSchema });
/** What a client sends. */
export type DealLose = z.input<typeof dealLoseSchema>;

/** A User named on a Deal. A Deactivated one stays named, marked as such. */
const dealUserSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});

/** An amount of money in the minor unit; a sum of prices, so not limited to a price's range. */
export const amountSchema = z.number().int().min(0);

/** A line of a Deal or of a sales Contract: a Product, a quantity and its price. */
export const productLineSchema = z.object({
  /** A Product retired since stays on the line, marked as such. */
  product: z.object({ id: idSchema, name: z.string(), retired: z.boolean() }),
  quantity: quantitySchema,
  /** The Product's price when the line was added. */
  price: priceSchema,
  /** Price × quantity, rounded half up to the minor unit. */
  amount: amountSchema,
});
export type ProductLine = z.infer<typeof productLineSchema>;

/** Open while it stands in a Stage; won or lost once it has ended. */
export const dealStateSchema = z.enum(["open", "won", "lost"]);
export type DealState = z.infer<typeof dealStateSchema>;

export const dealSchema = z.object({
  id: idSchema,
  /** The Company it is with. It never changes. */
  company: z.object({ id: idSchema, name: z.string() }),
  title: z.string(),
  /** The Users it is for, by name. */
  users: z.array(dealUserSchema),
  expectedCloseDate: calendarDateSchema,
  state: dealStateSchema,
  /** Where an open Deal stands; null once it has ended. */
  stage: z.object({ id: idSchema, name: z.string(), position: z.number().int().min(1) }).nullable(),
  /** In the order they were sent. */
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
  /** Who won or lost it, and when; null while it is open. */
  decided: z.object({ by: dealUserSchema, at: z.iso.datetime({ offset: true }) }).nullable(),
  createdBy: dealUserSchema,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type Deal = z.infer<typeof dealSchema>;

export const dealPageSchema = z.object({
  /** Newest first. */
  items: z.array(dealSchema),
  total: z.number().int().min(0),
});
export type DealPage = z.infer<typeof dealPageSchema>;

/** A page of a Company's Deals, newest first. */
export const dealQuerySchema = historyQuerySchema;
/** What a client sends (as query-string parameters). */
export type DealQuery = HistoryQuery;
export type DealQueryData = z.output<typeof dealQuerySchema>;

// ---------- Archiving ----------

/**
 * Archives a Deal on its own, or restores it: `version` and an optional Note. Only Admins and the
 * Owners of its Company may, whether it is open, won or lost.
 */
export const dealArchiveSchema = archiveSchema;
/** What a client sends. */
export type DealArchive = z.input<typeof dealArchiveSchema>;
/** What the server works with after validation and normalisation. */
export type DealArchiveData = z.output<typeof dealArchiveSchema>;

/**
 * An archived Deal, as the Archived view lists it: archived on its own, or along with its Company.
 * While its Company is archived it can't be restored on its own: restoring the Company restores
 * those archived along with it.
 */
export const archivedDealSchema = dealSchema.extend({
  company: z.object({ id: idSchema, name: z.string(), archived: z.boolean() }),
  archivedAt: z.iso.datetime({ offset: true }),
  /** Archived along with its Company (true) or on its own (false). */
  archivedAlongWithCompany: z.boolean(),
});
export type ArchivedDeal = z.infer<typeof archivedDealSchema>;

export const archivedDealPageSchema = z.object({
  /** Most recently archived first. */
  items: z.array(archivedDealSchema),
  total: z.number().int().min(0),
});
export type ArchivedDealPage = z.infer<typeof archivedDealPageSchema>;

/** A page of the Archived view's Deals, most recently archived first. */
export const archivedDealQuerySchema = historyQuerySchema;
/** What a client sends (as query-string parameters). */
export type ArchivedDealQuery = HistoryQuery;
export type ArchivedDealQueryData = z.output<typeof archivedDealQuerySchema>;

// ---------- The pipeline ----------

/**
 * The Deals across Companies (`GET /api/deals`): open ones unless `state` says otherwise
 * (repeatable: `state=won&state=lost`), optionally only those in one Stage (`stageId`, so only
 * open ones) or for one User (`userId`), in pages. A parameter sent once arrives as a string, sent
 * again as an array.
 */
export const dealPipelineQuerySchema = z.strictObject({
  state: z
    .union([dealStateSchema, z.array(dealStateSchema).min(1)])
    .transform((value) => [...new Set(Array.isArray(value) ? value : [value])])
    .default(["open"]),
  stageId: idSchema.optional(),
  userId: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
/** What a client sends (as query-string parameters). */
export interface DealPipelineQuery {
  state?: DealState[];
  stageId?: string;
  userId?: string;
  limit?: number;
  offset?: number;
}
/** What the server works with after validation and normalisation. */
export type DealPipelineQueryData = z.output<typeof dealPipelineQuerySchema>;

/** One Stage of the pipeline: how many of the Deals asked for stand in it, and their total. */
export const pipelineStageSchema = z.object({
  stage: z.object({ id: idSchema, name: z.string(), position: z.number().int().min(1) }),
  count: z.number().int().min(0),
  /** The sum of their totals, in the minor unit. */
  total: amountSchema,
});
export type PipelineStage = z.infer<typeof pipelineStageSchema>;

export const dealPipelineSchema = z.object({
  /** The currency every amount is in (ISO 4217), in its minor unit. */
  currency: currencySchema,
  /**
   * Every Stage, in order, with the count and total of the Deals asked for (across all pages) that
   * stand in it. Won and lost Deals stand in none.
   */
  stages: z.array(pipelineStageSchema),
  /**
   * A page of the Deals asked for: the open ones by Stage, then by expected close date; then the
   * won and lost ones, most recently decided first.
   */
  items: z.array(dealSchema),
  /** How many Deals were asked for, across all pages. */
  total: z.number().int().min(0),
});
export type DealPipeline = z.infer<typeof dealPipelineSchema>;

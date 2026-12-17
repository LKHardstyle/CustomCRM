import { z } from "zod";
import { currencySchema, PRICE_MAX, priceSchema } from "./catalogue.ts";
import { idSchema, versionSchema } from "./contacts.ts";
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

/** A User named on a Deal. A Deactivated one stays named, marked as such. */
const dealUserSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});

/** An amount of money in the minor unit; a sum of prices, so not limited to a price's range. */
export const amountSchema = z.number().int().min(0);

export const dealLineSchema = z.object({
  /** A Product retired since stays on the line, marked as such. */
  product: z.object({ id: idSchema, name: z.string(), retired: z.boolean() }),
  quantity: quantitySchema,
  /** The Product's price when the line was added. */
  price: priceSchema,
  /** Price × quantity, rounded half up to the minor unit. */
  amount: amountSchema,
});
export type DealLine = z.infer<typeof dealLineSchema>;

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

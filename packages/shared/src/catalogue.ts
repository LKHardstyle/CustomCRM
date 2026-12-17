import { z } from "zod";
import { idSchema, versionSchema } from "./contacts.ts";

/*
 * The Catalogue (see GLOSSARY.md, Product and Stage): what Deals and Contracts draw on, kept by
 * Admins. Every User reads it.
 */

const requiredText = (max: number) => z.string().trim().min(1).max(max);

// ---------- Products ----------

/**
 * The highest price a Product can have, in the minor unit of the configured currency (the
 * database stores prices as a 4-byte integer).
 */
export const PRICE_MAX = 2_147_483_647;

/** A price in the minor unit of the configured currency (cents): an integer, never a float. */
export const priceSchema = z.number().int().min(0).max(PRICE_MAX);

export const PRODUCT_NAME_MAX_LENGTH = 200;

export const productCreateSchema = z.strictObject({
  /** Unique among active Products, compared case-insensitively. */
  name: requiredText(PRODUCT_NAME_MAX_LENGTH),
  price: priceSchema,
});
export type ProductCreate = z.input<typeof productCreateSchema>;
export type ProductCreateData = z.output<typeof productCreateSchema>;

/**
 * Renames, reprices or retires a Product. Retiring can't be undone: a Product sold again is added
 * anew. Changing the price changes no Deal or Contract that already has it.
 */
export const productUpdateSchema = z.strictObject({
  version: versionSchema,
  name: requiredText(PRODUCT_NAME_MAX_LENGTH).optional(),
  price: priceSchema.optional(),
  retired: z.literal(true).optional(),
});
export type ProductUpdate = z.input<typeof productUpdateSchema>;
export type ProductUpdateData = z.output<typeof productUpdateSchema>;

export const productSchema = z.object({
  id: idSchema,
  name: z.string(),
  price: priceSchema,
  /** A retired Product can't be added to a Deal or Contract; those that have it keep it. */
  retired: z.boolean(),
  version: versionSchema,
});
export type Product = z.infer<typeof productSchema>;

/** The active Products, or with `includeRetired` all of them. */
export const productListQuerySchema = z.strictObject({
  includeRetired: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});
/** What a client sends (as query-string parameters). */
export interface ProductListQuery {
  includeRetired?: boolean;
}
export type ProductListQueryData = z.output<typeof productListQuerySchema>;

/** ISO 4217 code, such as "EUR". */
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);

export const productListSchema = z.object({
  /** The one currency the whole CRM uses, set in configuration; prices are in its minor unit. */
  currency: currencySchema,
  /** By name. */
  items: z.array(productSchema),
});
export type ProductList = z.infer<typeof productListSchema>;

// ---------- Stages ----------

export const STAGE_NAME_MAX_LENGTH = 100;

/** A position in the list of Stages, counted from 1. */
const positionSchema = z.number().int().min(1);

export const stageCreateSchema = z.strictObject({
  /** Unique among Stages, compared case-insensitively. Added at the end of the list. */
  name: requiredText(STAGE_NAME_MAX_LENGTH),
});
export type StageCreate = z.input<typeof stageCreateSchema>;
export type StageCreateData = z.output<typeof stageCreateSchema>;

/** Renames a Stage, or moves it to a position, the others keeping their order around it. */
export const stageUpdateSchema = z.strictObject({
  version: versionSchema,
  name: requiredText(STAGE_NAME_MAX_LENGTH).optional(),
  position: positionSchema.optional(),
});
export type StageUpdate = z.input<typeof stageUpdateSchema>;
export type StageUpdateData = z.output<typeof stageUpdateSchema>;

export const stageSchema = z.object({
  id: idSchema,
  name: z.string(),
  position: positionSchema,
  version: versionSchema,
});
export type Stage = z.infer<typeof stageSchema>;

export const stageListSchema = z.object({
  /** In the pipeline's order. There is always at least one. */
  items: z.array(stageSchema),
});
export type StageList = z.infer<typeof stageListSchema>;

// ---------- The one-time period ----------

export const ONE_TIME_PERIOD_MIN_MONTHS = 1;
export const ONE_TIME_PERIOD_MAX_MONTHS = 120;

/**
 * How long a one-time Contract counts as running after it starts. Changing it moves no existing
 * Contract.
 */
export const oneTimePeriodSchema = z.strictObject({
  months: z.number().int().min(ONE_TIME_PERIOD_MIN_MONTHS).max(ONE_TIME_PERIOD_MAX_MONTHS),
});
export type OneTimePeriod = z.infer<typeof oneTimePeriodSchema>;

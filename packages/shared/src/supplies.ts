import { z } from "zod";
import { currencySchema, priceSchema } from "./catalogue.ts";
import { idSchema, listQuerySchema, versionSchema, type ListQuery } from "./contacts.ts";
import { contractTermSchema } from "./contracts.ts";
import { amountSchema, quantitySchema } from "./deals.ts";
import { calendarDateSchema } from "./follow-ups.ts";

/*
 * Supplies (see GLOSSARY.md, Supply): what the Team buys from its Suppliers, from one shared list.
 * A Supply has a primary name, any number of other names and a unit. It has no price of its own:
 * each supplier Contract line carries the price agreed with that Supplier.
 */

export const SUPPLY_NAME_MAX_LENGTH = 200;
export const SUPPLY_UNIT_MAX_LENGTH = 50;
/** How many names one request may add. */
export const SUPPLY_NAMES_ADDED_MAX = 20;

/** A name: trimmed, and unique across every name of every Supply, compared case-insensitively. */
const supplyNameSchema = z.string().trim().min(1).max(SUPPLY_NAME_MAX_LENGTH);
/** What one of it is, so that quantities compare across Suppliers. */
const supplyUnitSchema = z.string().trim().min(1).max(SUPPLY_UNIT_MAX_LENGTH);

/**
 * Adds a Supply: its primary name and its unit ("piece", "kg", "licence"), so that quantities
 * compare across Suppliers. Owners of any Company and Admins may.
 */
export const supplyCreateSchema = z.strictObject({
  name: supplyNameSchema,
  unit: supplyUnitSchema,
});
/** What a client sends. */
export type SupplyCreate = z.input<typeof supplyCreateSchema>;
/** What the server works with after validation and normalisation. */
export type SupplyCreateData = z.output<typeof supplyCreateSchema>;

/** Names sent in one list, each once, compared case-insensitively. */
const supplyNamesSchema = z
  .array(supplyNameSchema)
  .min(1)
  .max(SUPPLY_NAMES_ADDED_MAX)
  .superRefine((names, ctx) => {
    const seen = new Set<string>();
    names.forEach((name, index) => {
      const key = name.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", path: [index], message: "This name is sent twice." });
      }
      seen.add(key);
    });
  });

/**
 * Edits a Supply at the `version` the client loaded. Owners of any Company and Admins may add
 * other names to it, such as "A4 paper" to "Printer paper"; only Admins may rename it, remove its
 * other names and change its unit. Names are removed first, then it is renamed, then names are
 * added, so one request can make one of its other names its primary name.
 */
export const supplyUpdateSchema = z
  .strictObject({
    version: versionSchema,
    /** Its new primary name (Admins). */
    name: supplyNameSchema.optional(),
    /** Its new unit (Admins). */
    unit: supplyUnitSchema.optional(),
    /** Other names to add (Owners of any Company and Admins). */
    addNames: supplyNamesSchema.optional(),
    /** Other names it has, to remove (Admins). */
    removeNames: supplyNamesSchema.optional(),
  })
  .refine(
    (edit) =>
      edit.name !== undefined ||
      edit.unit !== undefined ||
      edit.addNames !== undefined ||
      edit.removeNames !== undefined,
    { error: "Send a name, a unit, names to add or names to remove." },
  );
/** What a client sends. */
export type SupplyUpdate = z.input<typeof supplyUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type SupplyUpdateData = z.output<typeof supplyUpdateSchema>;

/**
 * Merges another Supply (`supplyId`) into this one, at the `version` of this one the client loaded.
 * Admins only. Every Contract line and every name of the other moves to this one, which keeps its
 * own name and unit; the other is gone. Both have to have the same unit.
 */
export const supplyMergeSchema = z.strictObject({
  version: versionSchema,
  supplyId: idSchema,
});
/** What a client sends. */
export type SupplyMerge = z.input<typeof supplyMergeSchema>;
export type SupplyMergeData = z.output<typeof supplyMergeSchema>;

export const supplySchema = z.object({
  id: idSchema,
  /** Its primary name. */
  name: z.string(),
  /** Its other names, alphabetically. Any of them finds it. */
  otherNames: z.array(z.string()),
  unit: z.string(),
  version: versionSchema,
});
export type Supply = z.infer<typeof supplySchema>;

export const supplyPageSchema = z.object({
  /** By primary name. */
  items: z.array(supplySchema),
  total: z.number().int().min(0),
});
export type SupplyPage = z.infer<typeof supplyPageSchema>;

/** Supplies by primary name; `search` keeps those any of whose names it matches, as Search does. */
export const supplyListQuerySchema = listQuerySchema;
/** What a client sends (as query-string parameters). */
export type SupplyListQuery = ListQuery;
export type SupplyListQueryData = z.output<typeof supplyListQuerySchema>;

/**
 * One supplier Contract's line of a Supply: what the Team buys of it from that Supplier, and at
 * what price, so that Suppliers compare.
 */
export const supplyLineItemSchema = z.object({
  contract: z.object({
    id: idSchema,
    term: contractTermSchema,
    startDate: calendarDateSchema,
    endDate: calendarDateSchema.nullable(),
    runsUntil: calendarDateSchema.nullable(),
    /** Whether the Contract runs on the server's today. */
    running: z.boolean(),
  }),
  /** The Company the Contract is with. */
  supplier: z.object({ id: idSchema, name: z.string() }),
  quantity: quantitySchema,
  /** The price agreed with the Supplier, per unit, in the minor unit. */
  price: priceSchema,
  /** Price × quantity, rounded half up to the minor unit. */
  amount: amountSchema,
});
export type SupplyLineItem = z.infer<typeof supplyLineItemSchema>;

/**
 * A Supply's lines across Suppliers, on active Contracts at active Companies: those running first, then
 * by price, cheapest first.
 */
export const supplyLinePageSchema = z.object({
  supply: supplySchema,
  /** The currency of the prices. */
  currency: currencySchema,
  items: z.array(supplyLineItemSchema),
  total: z.number().int().min(0),
});
export type SupplyLinePage = z.infer<typeof supplyLinePageSchema>;

/** A page of a Supply's lines. */
export const supplyLineQuerySchema = listQuerySchema.omit({ search: true });
/** What a client sends (as query-string parameters). */
export type SupplyLineQuery = z.input<typeof supplyLineQuerySchema>;
export type SupplyLineQueryData = z.output<typeof supplyLineQuerySchema>;

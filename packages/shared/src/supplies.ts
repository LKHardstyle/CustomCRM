import { z } from "zod";
import { idSchema, listQuerySchema, versionSchema, type ListQuery } from "./contacts.ts";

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
    { message: "Send a name, a unit, names to add or names to remove." },
  );
/** What a client sends. */
export type SupplyUpdate = z.input<typeof supplyUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type SupplyUpdateData = z.output<typeof supplyUpdateSchema>;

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

/** Supplies by primary name; `search` keeps those with any name containing it, in any case. */
export const supplyListQuerySchema = listQuerySchema;
/** What a client sends (as query-string parameters). */
export type SupplyListQuery = ListQuery;
export type SupplyListQueryData = z.output<typeof supplyListQuerySchema>;

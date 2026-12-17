import { z } from "zod";

/** Trims text; an empty optional field becomes null so "cleared" and "never set" are the same. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullable();

const requiredText = (max: number) => z.string().trim().min(1).max(max);

export const idSchema = z.uuid();
export const versionSchema = z.number().int().min(1);

// ---------- Companies ----------

const companyFields = {
  name: requiredText(200),
  legalName: optionalText(200),
  vatId: z
    .string()
    .transform((value) => value.replaceAll(/[\s.-]/g, "").toUpperCase())
    .pipe(z.union([z.literal(""), z.string().regex(/^[A-Z0-9]{4,20}$/, "Invalid VAT ID")]))
    .transform((value) => (value === "" ? null : value))
    .nullable(),
  website: z
    .string()
    .trim()
    .max(2048)
    .pipe(z.union([z.literal(""), z.url({ protocol: /^https?$/, normalize: true })]))
    .transform((value) => (value === "" ? null : value))
    .nullable(),
  street: optionalText(200),
  postalCode: optionalText(20),
  city: optionalText(100),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.union([z.literal(""), z.string().regex(/^[A-Z]{2}$/, "Use a two-letter country code")]))
    .transform((value) => (value === "" ? null : value))
    .nullable(),
};

/**
 * The Owners of a Company (see GLOSSARY.md, Owner): the Users who look after it, all equal. Any
 * number, none included; a repeated id names them once. Only active Users can be added. Only an
 * Admin or a current Owner may change them, and a Member can never add themselves (ADR 0006).
 * Kept as sent, repeats included, so an error points at the place the client sent the id.
 */
const ownerIdsSchema = z.array(idSchema);

// ---------- Relationships ----------

/**
 * What a Company is to the Team (see GLOSSARY.md, Relationship): a fixed list defined by the app,
 * in the order the app lists them.
 */
export const RELATIONSHIPS = [
  "prospect",
  "customer",
  "former-customer",
  "partner",
  "supplier",
  "former-supplier",
] as const;
export const relationshipSchema = z.enum(RELATIONSHIPS);
export type Relationship = z.infer<typeof relationshipSchema>;

export const relationshipLabels: Record<Relationship, string> = {
  prospect: "Prospect",
  customer: "Customer",
  "former-customer": "Former customer",
  partner: "Partner",
  supplier: "Supplier",
  "former-supplier": "Former supplier",
};

/** The History field a Company's Relationship changes are recorded under, one change per value. */
export const RELATIONSHIPS_HISTORY_FIELD = "relationships";

/** The Relationships a Company has at most one of, from each group. Partner is in none. */
export const EXCLUSIVE_RELATIONSHIPS = [
  ["prospect", "customer", "former-customer"],
  ["supplier", "former-supplier"],
] as const satisfies readonly (readonly Relationship[])[];

/** "A, B and C". */
function listed(words: readonly string[]): string {
  return words.length <= 1
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/**
 * A Company's Relationships: any number, none included, but at most one of each group in
 * `EXCLUSIVE_RELATIONSHIPS` (refused otherwise). A repeated value counts once. Kept in the app's
 * fixed order (`RELATIONSHIPS`), whatever order they were sent in.
 */
export const relationshipsSchema = z
  .array(relationshipSchema)
  .superRefine((values, ctx) => {
    for (const group of EXCLUSIVE_RELATIONSHIPS) {
      if (group.filter((value) => values.includes(value)).length > 1) {
        ctx.addIssue({
          code: "custom",
          message: `A company can be only one of ${listed(group.map((value) => relationshipLabels[value]))}.`,
        });
      }
    }
  })
  .transform((values) => RELATIONSHIPS.filter((value) => values.includes(value)));

export const companyCreateSchema = z.strictObject({
  name: companyFields.name,
  ownerIds: ownerIdsSchema.optional(),
  relationships: relationshipsSchema.optional(),
  legalName: companyFields.legalName.optional(),
  vatId: companyFields.vatId.optional(),
  website: companyFields.website.optional(),
  street: companyFields.street.optional(),
  postalCode: companyFields.postalCode.optional(),
  city: companyFields.city.optional(),
  countryCode: companyFields.countryCode.optional(),
});
/** What a client sends. */
export type CompanyCreate = z.input<typeof companyCreateSchema>;
/** What the server works with after validation and normalisation. */
export type CompanyCreateData = z.output<typeof companyCreateSchema>;

export const companyUpdateSchema = companyCreateSchema.partial().extend({ version: versionSchema });
/** What a client sends. */
export type CompanyUpdate = z.input<typeof companyUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type CompanyUpdateData = z.output<typeof companyUpdateSchema>;

/** An Owner of a Company. A Deactivated one stays an Owner, marked as such, until removed. */
export const companyOwnerSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});
export type CompanyOwner = z.infer<typeof companyOwnerSchema>;

export const companySchema = z.object({
  id: idSchema,
  name: z.string(),
  legalName: z.string().nullable(),
  vatId: z.string().nullable(),
  website: z.string().nullable(),
  street: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  countryCode: z.string().nullable(),
  contactPersonCount: z.number().int().min(0),
  /** Its Owners, by name. */
  owners: z.array(companyOwnerSchema),
  /** Its Relationships, in the app's fixed order. None is shown as "Not set". */
  relationships: z.array(relationshipSchema),
  /**
   * Those of its Relationships that were set by hand rather than following from its Deals and
   * Contracts (ADR 0007), in the same order.
   */
  relationshipsSetByHand: z.array(relationshipSchema),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type Company = z.infer<typeof companySchema>;

// ---------- Contact persons ----------

const contactPersonFields = {
  firstName: requiredText(100),
  lastName: requiredText(100),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.union([z.literal(""), z.email()]))
    .transform((value) => (value === "" ? null : value))
    .nullable(),
  phone: z
    .string()
    .trim()
    .pipe(z.union([z.literal(""), z.string().regex(/^[0-9+()/ -]{3,40}$/, "Invalid phone number")]))
    .transform((value) => (value === "" ? null : value))
    .nullable(),
  jobTitle: optionalText(200),
};

export const contactPersonCreateSchema = z.strictObject({
  firstName: contactPersonFields.firstName,
  lastName: contactPersonFields.lastName,
  email: contactPersonFields.email.optional(),
  phone: contactPersonFields.phone.optional(),
  jobTitle: contactPersonFields.jobTitle.optional(),
});
/** What a client sends. */
export type ContactPersonCreate = z.input<typeof contactPersonCreateSchema>;
/** What the server works with after validation and normalisation. */
export type ContactPersonCreateData = z.output<typeof contactPersonCreateSchema>;

/** `companyId` moves the Contact person to another company (a job change). */
export const contactPersonUpdateSchema = contactPersonCreateSchema
  .partial()
  .extend({ companyId: idSchema.optional(), version: versionSchema });
/** What a client sends. */
export type ContactPersonUpdate = z.input<typeof contactPersonUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type ContactPersonUpdateData = z.output<typeof contactPersonUpdateSchema>;

export const contactPersonSchema = z.object({
  id: idSchema,
  companyId: idSchema,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  jobTitle: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type ContactPerson = z.infer<typeof contactPersonSchema>;

// ---------- Shared request shapes ----------

/**
 * An Admin's optional note on an archive or restore: why it was done. It is shown to every User in
 * History and can never be changed (ADR 0005). Plain text, trimmed; an empty note is no note.
 */
export const NOTE_MAX_LENGTH = 500;
export const noteSchema = optionalText(NOTE_MAX_LENGTH).optional();

export const archiveSchema = z.strictObject({ version: versionSchema, note: noteSchema });
/** What a client sends. */
export type Archive = z.input<typeof archiveSchema>;
/** What the server works with after validation and normalisation. */
export type ArchiveData = z.output<typeof archiveSchema>;

export const listQuerySchema = z.strictObject({
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
/** What a client sends (as query-string parameters). */
export interface ListQuery {
  search?: string;
  limit?: number;
  offset?: number;
}
/** What the server works with after validation and normalisation. */
export type ListQueryData = z.output<typeof listQuerySchema>;

/** The Companies list's Relationship filter: a Relationship, or `none` for Companies without any. */
export const RELATIONSHIP_FILTER_NONE = "none";
export const relationshipFilterSchema = z.union([
  relationshipSchema,
  z.literal(RELATIONSHIP_FILTER_NONE),
]);
export type RelationshipFilterValue = z.infer<typeof relationshipFilterSchema>;

/**
 * The Companies list: a list query, plus `relationship`, repeatable. A Company matches if it has
 * any of the chosen Relationships, or has none at all when `none` is chosen. Left out, every
 * Company matches. A parameter sent once arrives as a string, sent again as an array.
 */
export const companyListQuerySchema = listQuerySchema.extend({
  relationship: z
    .union([relationshipFilterSchema, z.array(relationshipFilterSchema)])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .optional(),
});
/** What a client sends (as query-string parameters). */
export interface CompanyListQuery extends ListQuery {
  relationship?: RelationshipFilterValue[];
}
/** What the server works with after validation and normalisation. */
export type CompanyListQueryData = z.output<typeof companyListQuerySchema>;

const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int().min(0) });

export const companyPageSchema = pageSchema(companySchema);
export type CompanyPage = z.infer<typeof companyPageSchema>;
export const contactPersonPageSchema = pageSchema(contactPersonSchema);
export type ContactPersonPage = z.infer<typeof contactPersonPageSchema>;

export const idParamsSchema = z.strictObject({ id: idSchema });

// ---------- Archived records and restoring them ----------

/** An archived Company, as the Admins' Archived view lists it. */
export const archivedCompanySchema = z.object({
  id: idSchema,
  name: z.string(),
  city: z.string().nullable(),
  archivedAt: z.iso.datetime({ offset: true }),
  /** The Contact persons archived along with it, who are restored along with it. */
  contactPersonsAlongWith: z.number().int().min(0),
  /** Its Relationships, kept while it is archived. */
  relationships: z.array(relationshipSchema),
  version: versionSchema,
});
export type ArchivedCompany = z.infer<typeof archivedCompanySchema>;
export const archivedCompanyPageSchema = pageSchema(archivedCompanySchema);
export type ArchivedCompanyPage = z.infer<typeof archivedCompanyPageSchema>;

/** An archived Contact person, as the Admins' Archived view lists them. */
export const archivedContactPersonSchema = z.object({
  id: idSchema,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  jobTitle: z.string().nullable(),
  archivedAt: z.iso.datetime({ offset: true }),
  /** Archived along with their Company (true) or on their own (false). */
  archivedAlongWithCompany: z.boolean(),
  /** Their Company. If it is archived too, restoring them needs another, active Company. */
  company: z.object({ id: idSchema, name: z.string(), archived: z.boolean() }),
  version: versionSchema,
});
export type ArchivedContactPerson = z.infer<typeof archivedContactPersonSchema>;
export const archivedContactPersonPageSchema = pageSchema(archivedContactPersonSchema);
export type ArchivedContactPersonPage = z.infer<typeof archivedContactPersonPageSchema>;

/** Restores an archived Company, with the Contact persons archived along with it. */
export const companyRestoreSchema = archiveSchema;
/** What a client sends. */
export type CompanyRestore = z.input<typeof companyRestoreSchema>;
/** What the server works with after validation and normalisation. */
export type CompanyRestoreData = z.output<typeof companyRestoreSchema>;

/**
 * Restores an archived Contact person. `companyId` is the active Company to restore them into:
 * required when their own Company is archived, refused when it is active (they go back there).
 */
export const contactPersonRestoreSchema = companyRestoreSchema.extend({
  companyId: idSchema.optional(),
});
/** What a client sends. */
export type ContactPersonRestore = z.input<typeof contactPersonRestoreSchema>;
/** What the server works with after validation and normalisation. */
export type ContactPersonRestoreData = z.output<typeof contactPersonRestoreSchema>;

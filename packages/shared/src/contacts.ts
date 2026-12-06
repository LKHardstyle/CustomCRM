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

export const companyCreateSchema = z.strictObject({
  name: companyFields.name,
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
  employeeCount: z.number().int().min(0),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type Company = z.infer<typeof companySchema>;

// ---------- Employees ----------

const employeeFields = {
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

export const employeeCreateSchema = z.strictObject({
  firstName: employeeFields.firstName,
  lastName: employeeFields.lastName,
  email: employeeFields.email.optional(),
  phone: employeeFields.phone.optional(),
  jobTitle: employeeFields.jobTitle.optional(),
});
/** What a client sends. */
export type EmployeeCreate = z.input<typeof employeeCreateSchema>;
/** What the server works with after validation and normalisation. */
export type EmployeeCreateData = z.output<typeof employeeCreateSchema>;

/** `companyId` moves the person to another company (a job change). */
export const employeeUpdateSchema = employeeCreateSchema
  .partial()
  .extend({ companyId: idSchema.optional(), version: versionSchema });
/** What a client sends. */
export type EmployeeUpdate = z.input<typeof employeeUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type EmployeeUpdateData = z.output<typeof employeeUpdateSchema>;

export const employeeSchema = z.object({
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
export type Employee = z.infer<typeof employeeSchema>;

// ---------- Shared request shapes ----------

export const archiveSchema = z.strictObject({ version: versionSchema });
export type Archive = z.infer<typeof archiveSchema>;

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

const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int().min(0) });

export const companyPageSchema = pageSchema(companySchema);
export type CompanyPage = z.infer<typeof companyPageSchema>;
export const employeePageSchema = pageSchema(employeeSchema);
export type EmployeePage = z.infer<typeof employeePageSchema>;

export const idParamsSchema = z.strictObject({ id: idSchema });

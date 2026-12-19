import { z } from "zod";
import { idSchema } from "./contacts.ts";
import { interactionDirectionSchema, interactionKindSchema } from "./interactions.ts";

/**
 * The kinds of record Search finds (#64, ADR 0008), in the fixed order the dropdown groups them.
 * A new kind is added here, in its place in that order.
 */
export const SEARCH_KINDS = ["company", "interaction"] as const;
export const searchKindSchema = z.enum(SEARCH_KINDS);
export type SearchKind = z.infer<typeof searchKindSchema>;

/** What the dropdown calls each kind's group. */
export const searchKindLabels: Record<SearchKind, string> = {
  company: "Companies",
  interaction: "Interactions",
};

/** How many results of each kind the dropdown shows. */
export const SEARCH_DROPDOWN_LIMIT = 3;

/** The shortest and longest query Search accepts, after trimming. */
export const SEARCH_QUERY_MIN = 2;
export const SEARCH_QUERY_MAX = 200;

export const searchQuerySchema = z.strictObject({
  q: z.string().trim().min(SEARCH_QUERY_MIN).max(SEARCH_QUERY_MAX),
});
/** What a client sends (as query-string parameters). */
export type SearchQuery = z.input<typeof searchQuerySchema>;
/** What the server works with after validation and normalisation. */
export type SearchQueryData = z.output<typeof searchQuerySchema>;

/**
 * What marks a result as not in day-to-day use: finished (Done, Won, Lost, Ended), Retired,
 * Deactivated or Archived. Null for a record in use.
 */
export const SEARCH_STATES = [
  "done",
  "won",
  "lost",
  "ended",
  "retired",
  "deactivated",
  "archived",
] as const;
export const searchStateSchema = z.enum(SEARCH_STATES);
export type SearchState = z.infer<typeof searchStateSchema>;

/** The Company a result belongs to. */
export const searchCompanySchema = z.object({ id: idSchema, name: z.string() });

/** What every result carries, whatever its kind. */
const searchResultFields = {
  id: idSchema,
  /** Its name or title, as the result shows it. */
  title: z.string(),
  /** The Company it belongs to; null for a Company itself and for records without one. */
  company: searchCompanySchema.nullable(),
  state: searchStateSchema.nullable(),
};

export const companySearchResultSchema = z.object({
  kind: z.literal("company"),
  ...searchResultFields,
});

/** The longest snippet of a matched summary a result carries, ellipses included. */
export const SEARCH_SNIPPET_MAX = 160;

/**
 * An Interaction, found by its summary. It has no title of its own: its `title` is the snippet,
 * the part of its summary around the first word the query matched, with "…" where it is cut.
 */
export const interactionSearchResultSchema = z.object({
  kind: z.literal("interaction"),
  ...searchResultFields,
  company: searchCompanySchema,
  interactionKind: interactionKindSchema,
  direction: interactionDirectionSchema,
  happenedAt: z.iso.datetime({ offset: true }),
  contactPersons: z.array(z.object({ id: idSchema, firstName: z.string(), lastName: z.string() })),
});

/** One result: each kind adds what its row in the UI needs. */
export const searchResultSchema = z.discriminatedUnion("kind", [
  companySearchResultSchema,
  interactionSearchResultSchema,
]);
export type SearchResult = z.infer<typeof searchResultSchema>;

/** One kind's matches in the dropdown: how many there are, and the best few. */
export const searchGroupSchema = z.object({
  kind: searchKindSchema,
  total: z.number().int().min(1),
  results: z.array(searchResultSchema),
});
export type SearchGroup = z.infer<typeof searchGroupSchema>;

/** The dropdown: only the kinds with matches, in the fixed kind order. */
export const searchDropdownSchema = z.object({ groups: z.array(searchGroupSchema) });
export type SearchDropdown = z.infer<typeof searchDropdownSchema>;

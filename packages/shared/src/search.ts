import { z } from "zod";
import { idSchema, relationshipSchema } from "./contacts.ts";

/**
 * The kinds of record Search finds (#64, ADR 0008), in the fixed order the dropdown groups them.
 * A new kind is added here, in its place in that order.
 */
export const SEARCH_KINDS = ["company", "user"] as const;
export const searchKindSchema = z.enum(SEARCH_KINDS);
export type SearchKind = z.infer<typeof searchKindSchema>;

/** What the dropdown calls each kind's group. */
export const searchKindLabels: Record<SearchKind, string> = {
  company: "Companies",
  user: "Users",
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

/** How a result shows its state. */
export const searchStateLabels: Record<SearchState, string> = {
  done: "Done",
  won: "Won",
  lost: "Lost",
  ended: "Ended",
  retired: "Retired",
  deactivated: "Deactivated",
  archived: "Archived",
};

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

/** A User: their display name, Deactivated or not. A User belongs to no Company. */
export const userSearchResultSchema = z.object({
  kind: z.literal("user"),
  ...searchResultFields,
});

/** One result: each kind adds what its row in the UI needs. */
export const searchResultSchema = z.discriminatedUnion("kind", [
  companySearchResultSchema,
  userSearchResultSchema,
]);
export type SearchResult = z.infer<typeof searchResultSchema>;

/** One kind's matches in the dropdown: how many there are, and the best few. */
export const searchGroupSchema = z.object({
  kind: searchKindSchema,
  total: z.number().int().min(1),
  results: z.array(searchResultSchema),
});
export type SearchGroup = z.infer<typeof searchGroupSchema>;

/**
 * A shortcut (#103): a Stage or a Relationship whose displayed name the query matches, the same
 * way a record's name does. Stages and Relationships are never results, only shortcuts.
 */
export const searchShortcutSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stage"),
    id: idSchema,
    name: z.string(),
    /** Its open Deals at active Companies, as the pipeline counts them. */
    count: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("relationship"),
    relationship: relationshipSchema,
    name: z.string(),
    /** The active Companies that have it, as the Companies list's filter finds them. */
    count: z.number().int().min(0),
  }),
]);
export type SearchShortcut = z.infer<typeof searchShortcutSchema>;

/**
 * The dropdown: the shortcuts the query matches, best match first, then only the kinds with
 * matches, in the fixed kind order.
 */
export const searchDropdownSchema = z.object({
  shortcuts: z.array(searchShortcutSchema),
  groups: z.array(searchGroupSchema),
});
export type SearchDropdown = z.infer<typeof searchDropdownSchema>;

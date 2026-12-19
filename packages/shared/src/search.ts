import { z } from "zod";
import { idSchema, relationshipSchema } from "./contacts.ts";
import { contractTermSchema } from "./contracts.ts";
import { calendarDateSchema } from "./follow-ups.ts";
import { interactionDirectionSchema, interactionKindSchema } from "./interactions.ts";

/**
 * The kinds of record Search finds (#64, ADR 0008), in the fixed order the dropdown groups them.
 * A new kind is added here, in its place in that order.
 */
export const SEARCH_KINDS = [
  "company",
  "contact-person",
  "deal",
  "contract",
  "follow-up",
  "interaction",
  "product",
  "supply",
  "user",
] as const;
export const searchKindSchema = z.enum(SEARCH_KINDS);
export type SearchKind = z.infer<typeof searchKindSchema>;

/** What the dropdown calls each kind's group. */
export const searchKindLabels: Record<SearchKind, string> = {
  company: "Companies",
  "contact-person": "Contact persons",
  deal: "Deals",
  contract: "Contracts",
  "follow-up": "Follow-ups",
  interaction: "Interactions",
  product: "Products",
  supply: "Supplies",
  user: "Users",
};

/** How many results of each kind the dropdown shows. */
export const SEARCH_DROPDOWN_LIMIT = 3;

/** The shortest and longest query Search accepts, after trimming. */
export const SEARCH_QUERY_MIN = 2;
export const SEARCH_QUERY_MAX = 200;

/** How many results of one kind the results page loads at a time, unless told otherwise. */
export const SEARCH_PAGE_LIMIT = 50;

/**
 * Without `type`, the dropdown. With `type`, the results page: that kind's matches, `limit` at a
 * time from `offset`, and with `includeArchived` the archived ones the reader may see too. Paging
 * and archived records only make sense for one kind, so `limit`, `offset` and `includeArchived`
 * need `type`: the dropdown never shows archived records.
 */
export const searchQuerySchema = z
  .strictObject({
    q: z.string().trim().min(SEARCH_QUERY_MIN).max(SEARCH_QUERY_MAX),
    type: searchKindSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).max(100_000).optional(),
    includeArchived: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
  })
  .superRefine((query, ctx) => {
    if (query.type !== undefined) return;
    for (const key of ["limit", "offset", "includeArchived"] as const) {
      if (query[key] !== undefined) {
        ctx.addIssue({ code: "custom", path: [key], message: "Only allowed together with type." });
      }
    }
  });
/** What a client sends (as query-string parameters). */
export interface SearchQuery {
  q: string;
  type?: SearchKind;
  limit?: number;
  offset?: number;
  includeArchived?: boolean;
}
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

/** A Contact person: titled "First Last", with the Company they work at. */
export const contactPersonSearchResultSchema = z.object({
  kind: z.literal("contact-person"),
  ...searchResultFields,
  company: searchCompanySchema,
});

/** A Deal: its title and its Company, marked Won or Lost once decided. */
export const dealSearchResultSchema = z.object({
  kind: z.literal("deal"),
  ...searchResultFields,
  company: searchCompanySchema,
});

/**
 * A Contract, which has no name: titled by its term and kind ("Ongoing sales Contract",
 * "Partnership Contract"), with its kind, term and start date for the UI to tell it apart. Marked
 * Ended once it has an end date, even one still to come (#101), so it carries that date for the UI
 * to say whether it ends or has ended.
 */
export const contractSearchResultSchema = z.object({
  kind: z.literal("contract"),
  ...searchResultFields,
  company: searchCompanySchema,
  contractKind: z.enum(["sales", "supplier", "partnership"]),
  /** Null for a partnership Contract. */
  term: contractTermSchema.nullable(),
  startDate: calendarDateSchema,
  /** The day it ends or ended; null while it has none. */
  endDate: calendarDateSchema.nullable(),
});

/** A Follow-up: its description is its title, it always has a Company, and it shows when it is due. */
export const followUpSearchResultSchema = z.object({
  kind: z.literal("follow-up"),
  ...searchResultFields,
  company: searchCompanySchema,
  dueDate: calendarDateSchema,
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

/** A Product: marked Retired once retired. It belongs to no Company. */
export const productSearchResultSchema = z.object({
  kind: z.literal("product"),
  ...searchResultFields,
});

/** A Supply, titled by its primary name, whichever of its names matched. It belongs to no Company. */
export const supplySearchResultSchema = z.object({
  kind: z.literal("supply"),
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
  contactPersonSearchResultSchema,
  dealSearchResultSchema,
  contractSearchResultSchema,
  followUpSearchResultSchema,
  interactionSearchResultSchema,
  productSearchResultSchema,
  supplySearchResultSchema,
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

/** How many matches one kind has: a tab of the results page. */
export const searchKindTotalSchema = z.object({
  kind: searchKindSchema,
  total: z.number().int().min(0),
});
export type SearchKindTotal = z.infer<typeof searchKindTotalSchema>;

/**
 * The results page: one page of one kind's matches in rank order, how many it has in all, and
 * every kind's total, in the fixed kind order, for the tabs.
 */
export const searchPageSchema = z.object({
  items: z.array(searchResultSchema),
  total: z.number().int().min(0),
  kinds: z.array(searchKindTotalSchema),
});
export type SearchPage = z.infer<typeof searchPageSchema>;

/** What `GET /api/search` answers: the dropdown without `type`, the results page with it. */
export const searchResponseSchema = z.union([searchDropdownSchema, searchPageSchema]);
export type SearchResponse = z.infer<typeof searchResponseSchema>;

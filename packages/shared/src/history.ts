import { z } from "zod";
import { idSchema } from "./contacts.ts";

/**
 * History: every change made to a Company, Contact person, Interaction, Follow-up or Deal, who made it,
 * when, and what changed (see GLOSSARY.md). Nobody can change or remove an entry once it is
 * written (ADR 0005).
 */

/**
 * The kinds of change History records. A move is a Contact person changing Company. Restoring a
 * Contact person into another Company is one restore, which lists the Company as changed.
 */
export const historyKindSchema = z.enum(["created", "edited", "moved", "archived", "restored"]);
export type HistoryKind = z.infer<typeof historyKindSchema>;

/**
 * One changed field, named as the API names it (`city`, `companyId`, …), with its value before
 * and after. Technical fields (`version`, timestamps) are never listed. On an Interaction or a
 * Follow-up, each Contact person or User added or removed is a change of its own
 * (`contactPersons`, `users`), naming them: a removed one as `old`, an added one as `new`.
 */
export const historyChangeSchema = z.object({
  field: z.string(),
  old: z.string().nullable(),
  new: z.string().nullable(),
});
export type HistoryChange = z.infer<typeof historyChangeSchema>;

/** The User who made a change. A Deactivated User keeps their name, marked as such. */
export const historyAuthorSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});
export type HistoryAuthor = z.infer<typeof historyAuthorSchema>;

/** The Deal or Contract whose change changed a Company's Relationships. */
export const historyCauseSchema = z.object({
  kind: z.enum(["deal", "contract"]),
  id: idSchema,
});
export type HistoryCause = z.infer<typeof historyCauseSchema>;

export const historyEntrySchema = z.object({
  id: idSchema,
  kind: historyKindSchema,
  at: z.iso.datetime({ offset: true }),
  /**
   * The User who made the change, or null when the CRM itself made it, on a Company's entry with a
   * cause: its Relationships changed because time passed (the expiry sweep), or a Relationship set
   * by hand now follows from the Deal or Contract that confirmed it.
   */
  author: historyAuthorSchema.nullable(),
  changes: z.array(historyChangeSchema),
  /**
   * On a Contact person's entry: the Company whose archive or restore this was part of, with
   * that Company's entry. Null when the change was made to the Contact person on their own.
   */
  alongWithCompany: z.object({ companyId: idSchema, entryId: idSchema }).nullable(),
  /**
   * The Admin's note on an archive or restore, or null. A Contact person's entry made along with
   * their Company shows the Company's note.
   */
  note: z.string().nullable(),
  /** On a Company's archive or restore entry: the Contact persons archived or restored along with it. */
  contactPersons: z.array(z.object({ id: idSchema, firstName: z.string(), lastName: z.string() })),
  /**
   * On a Company's entry that changes its Relationships because of a Deal or Contract: that Deal
   * or Contract. Null on every other entry, and on Relationships set by hand.
   */
  cause: historyCauseSchema.nullable(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const historyPageSchema = z.object({
  /** When History started being recorded. Older changes are not in it. */
  startsAt: z.iso.datetime({ offset: true }),
  /** Newest first. */
  items: z.array(historyEntrySchema),
  total: z.number().int().min(0),
  /** The name of every Company an entry mentions by id (moves, archives along with). */
  companyNames: z.record(idSchema, z.string()),
  /**
   * What names each Deal and Contract the entries give as their `cause`, by id, and whether it has
   * been archived since (on its own or along with its Company), so that it can't be shown on the
   * Company page.
   */
  causes: z.object({
    deals: z.record(idSchema, z.object({ title: z.string(), archived: z.boolean() })),
    contracts: z.record(
      idSchema,
      z.object({
        kind: z.enum(["sales", "supplier", "partnership"]),
        startDate: z.iso.date(),
        archived: z.boolean(),
      }),
    ),
  }),
});
export type HistoryPage = z.infer<typeof historyPageSchema>;

export const historyQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
/** What a client sends (as query-string parameters). */
export interface HistoryQuery {
  limit?: number;
  offset?: number;
}
/** What the server works with after validation and normalisation. */
export type HistoryQueryData = z.output<typeof historyQuerySchema>;

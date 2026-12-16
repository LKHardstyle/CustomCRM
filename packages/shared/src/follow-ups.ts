import { z } from "zod";
import { archiveSchema, idSchema, versionSchema } from "./contacts.ts";
import { historyQuerySchema, type HistoryQuery } from "./history.ts";
import { interactionKindSchema } from "./interactions.ts";

/**
 * Follow-ups: the next contact the Team plans with a Company, due on a given day, for one or more
 * Users, and with none, one or several of its Contact persons (see GLOSSARY.md). A Follow-up is
 * either Done or not; it is overdue once its day has passed and it is not Done. "Today" is always
 * the viewer's: nothing about time zones is stored.
 */

export const DESCRIPTION_MAX_LENGTH = 500;

/** Ids, each named once: naming someone twice names them once. */
const idsSchema = z.array(idSchema).transform((values) => [...new Set(values)]);
/** The Users a Follow-up is for: one or more. */
const userIdsSchema = z
  .array(idSchema)
  .min(1)
  .transform((values) => [...new Set(values)]);

/** What to do: plain text, trimmed, required. */
const descriptionSchema = z.string().trim().min(1).max(DESCRIPTION_MAX_LENGTH);

/** A calendar day, `YYYY-MM-DD`, with no time of day. */
export const calendarDateSchema = z.iso.date();

/**
 * Plans a Follow-up at an active Company. The Users must be active and the Contact persons active
 * and working for that Company; the due date must not be earlier than the server's UTC date minus
 * one day, so it is still today somewhere; the Interaction, if given, must be active and at the
 * same Company. The API checks those.
 *
 * Left out, `userIds` and `contactPersonIds` are copied from the Interaction it came after, as
 * they are at that moment (only those who may still be named), or else are the planning User and
 * no Contact persons.
 */
export const followUpCreateSchema = z.strictObject({
  description: descriptionSchema,
  dueDate: calendarDateSchema,
  userIds: userIdsSchema.optional(),
  contactPersonIds: idsSchema.optional(),
  /** The Interaction it came after, for context only. */
  interactionId: idSchema.nullable().optional(),
});
/** What a client sends. */
export type FollowUpCreate = z.input<typeof followUpCreateSchema>;
/** What the server works with after validation and normalisation. */
export type FollowUpCreateData = z.output<typeof followUpCreateSchema>;

/**
 * Edits a Follow-up, everything but its Company, or marks it Done or undoes that. Fields left out
 * stay as they are; `interactionId: null` clears the link. Only its Users, its Company's Owners
 * and Admins may. People already on it may stay though they have been archived, moved or
 * Deactivated since, an unchanged due date may stay though it has passed, and an unchanged link
 * may stay though its Interaction has been archived.
 */
export const followUpUpdateSchema = z.strictObject({
  description: descriptionSchema.optional(),
  dueDate: calendarDateSchema.optional(),
  userIds: userIdsSchema.optional(),
  contactPersonIds: idsSchema.optional(),
  interactionId: idSchema.nullable().optional(),
  done: z.boolean().optional(),
  version: versionSchema,
});
/** What a client sends. */
export type FollowUpUpdate = z.input<typeof followUpUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type FollowUpUpdateData = z.output<typeof followUpUpdateSchema>;

/** A User named on a Follow-up. A Deactivated one stays named, marked as such. */
const followUpUserSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});

/**
 * A Follow-up, naming everyone on it. A Contact person archived or moved to another Company since,
 * and a User Deactivated since, stay named, marked as such.
 */
export const followUpSchema = z.object({
  id: idSchema,
  /** The Company it is planned with. It never changes. */
  company: z.object({ id: idSchema, name: z.string() }),
  contactPersons: z.array(
    z.object({
      id: idSchema,
      firstName: z.string(),
      lastName: z.string(),
      archived: z.boolean(),
      /** Now works for another Company. */
      movedAway: z.boolean(),
    }),
  ),
  /** The Users it is for. */
  users: z.array(followUpUserSchema),
  description: z.string(),
  dueDate: calendarDateSchema,
  /** The Interaction it came after, marked if it has been archived since. */
  interaction: z
    .object({
      id: idSchema,
      kind: interactionKindSchema,
      happenedAt: z.iso.datetime({ offset: true }),
      archived: z.boolean(),
    })
    .nullable(),
  createdBy: followUpUserSchema,
  /** Who marked it Done and when, or null while it isn't Done. */
  done: z.object({ by: followUpUserSchema, at: z.iso.datetime({ offset: true }) }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type FollowUp = z.infer<typeof followUpSchema>;

export const followUpPageSchema = z.object({
  /** Oldest due first. */
  items: z.array(followUpSchema),
  total: z.number().int().min(0),
});
export type FollowUpPage = z.infer<typeof followUpPageSchema>;

/** A page of Follow-ups, oldest due first: those not Done, or with `includeDone` all of them. */
export const followUpQuerySchema = historyQuerySchema.extend({
  includeDone: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});
/**
 * What a client sends (as query-string parameters). Written out, as `UnansweredQuery` is: the
 * schema's input type would accept anything as `limit` and `offset`, which it coerces.
 */
export interface FollowUpQuery extends HistoryQuery {
  includeDone?: boolean;
}
export type FollowUpQueryData = z.output<typeof followUpQuerySchema>;

/** The navigation count: due on or before `today`, the viewer's local date. */
export const followUpCountQuerySchema = z.strictObject({ today: calendarDateSchema });
/** What a client sends (as query-string parameters). */
export interface FollowUpCountQuery {
  today: string;
}

/** How many of the signed-in User's Follow-ups are not Done and due on or before `today`. */
export const followUpCountSchema = z.object({ count: z.number().int().min(0) });
export type FollowUpCount = z.infer<typeof followUpCountSchema>;

/**
 * Archives a Follow-up on its own, or restores it: `version` and an optional Note. Only Admins and
 * the Owners of its Company may.
 */
export const followUpArchiveSchema = archiveSchema;
/** What a client sends. */
export type FollowUpArchive = z.input<typeof followUpArchiveSchema>;
/** What the server works with after validation and normalisation. */
export type FollowUpArchiveData = z.output<typeof followUpArchiveSchema>;

/**
 * An archived Follow-up, as the Archived view lists it: archived on its own, or along with its
 * Company. While its Company is archived it can't be restored on its own: restoring the Company
 * restores those archived along with it.
 */
export const archivedFollowUpSchema = followUpSchema.extend({
  company: z.object({ id: idSchema, name: z.string(), archived: z.boolean() }),
  archivedAt: z.iso.datetime({ offset: true }),
  /** Archived along with its Company (true) or on its own (false). */
  archivedAlongWithCompany: z.boolean(),
});
export type ArchivedFollowUp = z.infer<typeof archivedFollowUpSchema>;

export const archivedFollowUpPageSchema = z.object({
  /** Most recently archived first. */
  items: z.array(archivedFollowUpSchema),
  total: z.number().int().min(0),
});
export type ArchivedFollowUpPage = z.infer<typeof archivedFollowUpPageSchema>;

/** A page of the Archived view's Follow-ups, most recently archived first. */
export const archivedFollowUpQuerySchema = historyQuerySchema;
/** What a client sends (as query-string parameters). */
export type ArchivedFollowUpQuery = HistoryQuery;
export type ArchivedFollowUpQueryData = z.output<typeof archivedFollowUpQuerySchema>;

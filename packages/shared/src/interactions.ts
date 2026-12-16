import { z } from "zod";
import { archiveSchema, idSchema, versionSchema } from "./contacts.ts";
import { historyQuerySchema, type HistoryQuery } from "./history.ts";

/**
 * Interactions: calls, meetings, emails and other contact the team has with the Contact persons of
 * a Company, including attempts that reached nobody (see GLOSSARY.md). One Interaction counts for
 * every User who took part.
 */

/** The kinds of Interaction. The list is fixed: changing it is a code change. */
export const interactionKindSchema = z.enum(["call", "meeting", "email", "other"]);
export type InteractionKind = z.infer<typeof interactionKindSchema>;

/** Whether the team contacted them (outgoing) or they contacted the team (incoming). */
export const interactionDirectionSchema = z.enum(["outgoing", "incoming"]);
export type InteractionDirection = z.infer<typeof interactionDirectionSchema>;

/** Whether anyone was reached: a call nobody answered, or a meeting nobody came to, was not. */
export const interactionOutcomeSchema = z.enum(["reached", "not-reached"]);
export type InteractionOutcome = z.infer<typeof interactionOutcomeSchema>;

export const SUMMARY_MAX_LENGTH = 5000;

/** The Contact persons or Users of an Interaction: one or more ids, each named once. */
const participantIdsSchema = z
  .array(idSchema)
  .min(1)
  .transform((values) => [...new Set(values)]);

/**
 * Logs an Interaction on a Company. The Contact persons must be active and work for that Company,
 * the Users must be active (not Deactivated), and the moment must not be in the future by the
 * server's clock; the API checks those. The User logging it need not be among `userIds`.
 */
export const interactionCreateSchema = z.strictObject({
  contactPersonIds: participantIdsSchema,
  userIds: participantIdsSchema,
  kind: interactionKindSchema,
  direction: interactionDirectionSchema,
  outcome: interactionOutcomeSchema,
  /** The exact moment it happened. */
  happenedAt: z.iso.datetime({ offset: true }),
  /** Plain text, trimmed; blank means none. */
  summary: z
    .string()
    .trim()
    .max(SUMMARY_MAX_LENGTH)
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional(),
});
/** What a client sends. */
export type InteractionCreate = z.input<typeof interactionCreateSchema>;
/** What the server works with after validation and normalisation. */
export type InteractionCreateData = z.output<typeof interactionCreateSchema>;

/**
 * Edits an Interaction: any of its fields but the Company, which never changes. Fields left out
 * stay as they are. Only a User who took part may edit it. It is checked as logging is, except
 * that people already named on it may stay though they have been archived, moved to another
 * Company or Deactivated since.
 */
export const interactionUpdateSchema = interactionCreateSchema.partial().extend({
  /**
   * Marks it answered by hand, for a reply that wasn't logged, or undoes that. Only an outgoing
   * Email, or an outgoing Call that reached nobody, as the edit leaves it, can be marked answered.
   */
  markedAnswered: z.boolean().optional(),
  version: versionSchema,
});
/** What a client sends. */
export type InteractionUpdate = z.input<typeof interactionUpdateSchema>;
/** What the server works with after validation and normalisation. */
export type InteractionUpdateData = z.output<typeof interactionUpdateSchema>;

/**
 * An Interaction, naming everyone in it. People archived or Deactivated since stay named, marked
 * as such.
 */
export const interactionSchema = z.object({
  id: idSchema,
  /** The Company it took place with. It stays there when a Contact person moves on. */
  company: z.object({ id: idSchema, name: z.string() }),
  contactPersons: z.array(
    z.object({
      id: idSchema,
      firstName: z.string(),
      lastName: z.string(),
      archived: z.boolean(),
      /** Whether they work for another Company now. */
      movedAway: z.boolean(),
    }),
  ),
  /** The Users who took part. */
  users: z.array(z.object({ id: idSchema, displayName: z.string(), deactivated: z.boolean() })),
  kind: interactionKindSchema,
  direction: interactionDirectionSchema,
  outcome: interactionOutcomeSchema,
  happenedAt: z.iso.datetime({ offset: true }),
  summary: z.string().nullable(),
  /**
   * Worked out, never entered: an outgoing Email, or an outgoing Call that reached nobody, until a
   * later incoming, reached Interaction with any of its Contact persons, or until it is marked
   * answered.
   */
  unanswered: z.boolean(),
  /** A User who took part marked it answered by hand, for a reply that wasn't logged. */
  markedAnswered: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  version: versionSchema,
});
export type Interaction = z.infer<typeof interactionSchema>;

export const interactionPageSchema = z.object({
  /** Newest first, by the moment each happened. */
  items: z.array(interactionSchema),
  total: z.number().int().min(0),
});
export type InteractionPage = z.infer<typeof interactionPageSchema>;

/**
 * An archived Interaction, as the Admins' Archived view lists it: archived on its own, or along
 * with its Company. While its Company is archived it can't be restored on its own: restoring the
 * Company restores those archived along with it.
 */
export const archivedInteractionSchema = interactionSchema.extend({
  company: z.object({ id: idSchema, name: z.string(), archived: z.boolean() }),
  archivedAt: z.iso.datetime({ offset: true }),
  /** Archived along with its Company (true) or on its own (false). */
  archivedAlongWithCompany: z.boolean(),
});
export type ArchivedInteraction = z.infer<typeof archivedInteractionSchema>;

export const archivedInteractionPageSchema = z.object({
  /** Most recently archived first. */
  items: z.array(archivedInteractionSchema),
  total: z.number().int().min(0),
});
export type ArchivedInteractionPage = z.infer<typeof archivedInteractionPageSchema>;

/** Archives an Interaction on its own, or restores it: `version` and an Admin's optional note. */
export const interactionArchiveSchema = archiveSchema;
/** What a client sends. */
export type InteractionArchive = z.input<typeof interactionArchiveSchema>;
/** What the server works with after validation and normalisation. */
export type InteractionArchiveData = z.output<typeof interactionArchiveSchema>;

/** A page of Interactions, paged as History is. */
export const interactionQuerySchema = historyQuerySchema;
/** What a client sends (as query-string parameters). */
export type InteractionQuery = HistoryQuery;
export type InteractionQueryData = z.output<typeof interactionQuerySchema>;

/** A page of Unanswered Interactions, oldest first: everyone's, or those a User took part in. */
export const unansweredQuerySchema = interactionQuerySchema.extend({
  userId: idSchema.optional(),
});
/**
 * What a client sends (as query-string parameters). Written out, as `ListQuery` is: the schema's
 * input type would accept anything as `limit` and `offset`, which it coerces.
 */
export interface UnansweredQuery extends InteractionQuery {
  userId?: string;
}
export type UnansweredQueryData = z.output<typeof unansweredQuerySchema>;

/**
 * A User, as offered to choose from: the Users who took part in an Interaction, or whose
 * Interactions to list. A Deactivated User is marked as such.
 */
export const userChoiceSchema = z.object({
  id: idSchema,
  displayName: z.string(),
  deactivated: z.boolean(),
});
export type UserChoice = z.infer<typeof userChoiceSchema>;

/** Users by name: the active ones, who can take part in an Interaction, or everyone. */
export const userChoiceListSchema = z.object({ items: z.array(userChoiceSchema) });
export type UserChoiceList = z.infer<typeof userChoiceListSchema>;

export const userChoiceQuerySchema = z.strictObject({
  /** Lists Deactivated Users too, such as to read their Interactions. */
  includeDeactivated: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});
/** What a client sends (as query-string parameters). */
export interface UserChoiceQuery {
  includeDeactivated?: boolean;
}

import { z } from "zod";
import { idSchema, versionSchema } from "./contacts.ts";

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

/** The most Contact persons, and the most Users, one Interaction can name. */
export const INTERACTION_PARTICIPANTS_MAX = 50;

/** One or more ids, each named once. */
const ids = z
  .array(idSchema)
  .min(1)
  .max(INTERACTION_PARTICIPANTS_MAX)
  .transform((values) => [...new Set(values)]);

/**
 * Logs an Interaction on a Company. The Contact persons must be active and work for that Company,
 * the Users must be active (not Deactivated), and the moment must not be in the future by the
 * server's clock; the API checks those. The User logging it need not be among `userIds`.
 */
export const interactionCreateSchema = z.strictObject({
  contactPersonIds: ids,
  userIds: ids,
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
    }),
  ),
  /** The Users who took part. */
  users: z.array(z.object({ id: idSchema, displayName: z.string(), deactivated: z.boolean() })),
  kind: interactionKindSchema,
  direction: interactionDirectionSchema,
  outcome: interactionOutcomeSchema,
  happenedAt: z.iso.datetime({ offset: true }),
  summary: z.string().nullable(),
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

export const interactionQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
/** What a client sends (as query-string parameters). */
export interface InteractionQuery {
  limit?: number;
  offset?: number;
}
/** What the server works with after validation and normalisation. */
export type InteractionQueryData = z.output<typeof interactionQuerySchema>;

/** An active User, as offered to pick the Users who took part in an Interaction. */
export const activeUserSchema = z.object({ id: idSchema, displayName: z.string() });
export type ActiveUser = z.infer<typeof activeUserSchema>;

/** Every active User, by name. */
export const activeUserListSchema = z.object({ items: z.array(activeUserSchema) });
export type ActiveUserList = z.infer<typeof activeUserListSchema>;

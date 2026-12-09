import {
  interactionDirectionSchema,
  interactionKindSchema,
  interactionOutcomeSchema,
  type Interaction,
  type InteractionDirection,
  type InteractionKind,
  type InteractionOutcome,
} from "@customcrm/shared";

export const KIND_LABELS: Record<InteractionKind, string> = {
  call: "Call",
  meeting: "Meeting",
  email: "Email",
  other: "Other",
};

export const DIRECTION_LABELS: Record<InteractionDirection, string> = {
  outgoing: "Outgoing",
  incoming: "Incoming",
};

export const OUTCOME_LABELS: Record<InteractionOutcome, string> = {
  reached: "Reached",
  "not-reached": "Not reached",
};

/** A moment in the viewer's local time zone, such as "9 Dec 2026, 14:00". */
const moment = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

export function formatMoment(iso: string): string {
  return moment.format(new Date(iso));
}

/**
 * A value of an Interaction's field as History stores it, in the words of the form that sets it;
 * undefined for a field shown as it is stored, such as the summary.
 */
export function interactionFieldValue(field: string, text: string): string | undefined {
  switch (field) {
    case "kind": {
      const kind = interactionKindSchema.safeParse(text);
      return kind.success ? KIND_LABELS[kind.data] : undefined;
    }
    case "direction": {
      const direction = interactionDirectionSchema.safeParse(text);
      return direction.success ? DIRECTION_LABELS[direction.data] : undefined;
    }
    case "outcome": {
      const outcome = interactionOutcomeSchema.safeParse(text);
      return outcome.success ? OUTCOME_LABELS[outcome.data] : undefined;
    }
    case "happenedAt":
      return formatMoment(text);
    case "markedAnswered":
      return text === "true" ? "Yes" : text === "false" ? "No" : undefined;
    default:
      return undefined;
  }
}

/**
 * The heading of an Interaction, built from its facts and never stored: kind, who (the arrow points
 * the way the contact went), when, and whether nobody was reached. For example
 * "Call · Anna Schulz, Ben Bauer → Maria Schmidt (Globex) · 9 Dec 2026, 14:00 · not reached".
 * People archived or Deactivated since are marked. In three parts, so the moment can be marked up
 * as one: the heading is `${lead} · ${moment}${tail}`.
 */
export function interactionHeading(interaction: Interaction): {
  lead: string;
  moment: string;
  tail: string;
} {
  const users = interaction.users
    .map((user) =>
      user.deactivated ? `${user.displayName} (no longer has access)` : user.displayName,
    )
    .join(", ");
  const contactPersons = interaction.contactPersons
    .map((cp) => `${cp.firstName} ${cp.lastName}${cp.archived ? " (archived)" : ""}`)
    .join(", ");
  const them = `${contactPersons} (${interaction.company.name})`;
  const who = interaction.direction === "outgoing" ? `${users} → ${them}` : `${them} → ${users}`;
  return {
    lead: `${KIND_LABELS[interaction.kind]} · ${who}`,
    moment: formatMoment(interaction.happenedAt),
    tail: interaction.outcome === "not-reached" ? " · not reached" : "",
  };
}

/** A piece of a summary: plain text, or a web link to make clickable. */
export type SummaryPart = { text: string } | { link: string };

const URL_PATTERN = /https?:\/\/[^\s<>"]+/g;
/** Punctuation that ends the sentence around a link rather than the link itself. */
const TRAILING_PUNCTUATION = /[.,;:!?'")\]]+$/;

/** Splits a summary into text and the http(s) links in it, so links can be made clickable. */
export function summaryParts(summary: string): SummaryPart[] {
  const parts: SummaryPart[] = [];
  let textStart = 0;
  for (const match of summary.matchAll(URL_PATTERN)) {
    const link = match[0].replace(TRAILING_PUNCTUATION, "");
    if (match.index > textStart) {
      parts.push({ text: summary.slice(textStart, match.index) });
    }
    parts.push({ link });
    textStart = match.index + link.length;
  }
  if (textStart < summary.length) parts.push({ text: summary.slice(textStart) });
  return parts;
}

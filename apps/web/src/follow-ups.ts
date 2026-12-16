import type { FollowUp } from "@customcrm/shared";

/**
 * A day as the browser sees it, `YYYY-MM-DD`: "today", "due" and "overdue" follow whoever is
 * looking, in their own time zone. Never `toISOString()`, which is the UTC day.
 */
export function localDate(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/**
 * A calendar day such as "9 Dec 2026", the same in every time zone: it is read as a UTC day and
 * shown as one, so no time zone can shift it.
 */
export function formatDueDate(date: string): string {
  return day.format(new Date(`${date}T00:00:00Z`));
}

/** Whether a Follow-up is overdue for a viewer whose day is `today`: its day has passed, not Done. */
export function isOverdue(followUp: Pick<FollowUp, "dueDate" | "done">, today: string): boolean {
  return followUp.done === null && followUp.dueDate < today;
}

/** A value of a Follow-up's field as History stores it, in words; undefined for others. */
export function followUpFieldValue(field: string, text: string): string | undefined {
  switch (field) {
    case "dueDate":
      return formatDueDate(text);
    case "done":
      return text === "true" ? "Yes" : text === "false" ? "No" : undefined;
    case "interactionId":
      return "An Interaction";
    default:
      return undefined;
  }
}

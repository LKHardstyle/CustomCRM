import { relationshipLabels, relationshipSchema, type Relationship } from "@customcrm/shared";

/** A Company's Relationships as one line of names, or "Not set" if it has none. */
export function relationshipNames(relationships: readonly Relationship[]): string {
  return relationships.length === 0
    ? "Not set"
    : relationships.map((value) => relationshipLabels[value]).join(", ");
}

/** A Relationship as History stores it, named as the picker names it; undefined for any other value. */
export function relationshipValue(text: string): string | undefined {
  const value = relationshipSchema.safeParse(text);
  return value.success ? relationshipLabels[value.data] : undefined;
}

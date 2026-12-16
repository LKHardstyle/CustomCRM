import {
  RELATIONSHIP_FILTER_NONE,
  RELATIONSHIPS,
  relationshipLabels,
  type RelationshipFilterValue,
} from "@customcrm/shared";
import type { ReactElement } from "react";

/** What the filter offers, in this order: each Relationship, then "Not set". */
const OPTIONS: readonly { value: RelationshipFilterValue; label: string }[] = [
  ...RELATIONSHIPS.map((value) => ({ value, label: relationshipLabels[value] })),
  { value: RELATIONSHIP_FILTER_NONE, label: "Not set" },
];

/**
 * Filters a list of Companies by Relationship: any of the ticked values, "Not set" for Companies
 * without any. Nothing ticked filters nothing. `value` is kept in the order the filter offers.
 */
export function RelationshipFilter({
  value,
  onChange,
}: {
  value: readonly RelationshipFilterValue[];
  onChange: (value: RelationshipFilterValue[]) => void;
}): ReactElement {
  return (
    <fieldset className="filter">
      <legend>Relationship</legend>
      {OPTIONS.map((option) => (
        <label key={option.value} className="checkbox">
          <input
            type="checkbox"
            checked={value.includes(option.value)}
            onChange={(event) => {
              onChange(
                OPTIONS.map((o) => o.value).filter((v) =>
                  v === option.value ? event.target.checked : value.includes(v),
                ),
              );
            }}
          />{" "}
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

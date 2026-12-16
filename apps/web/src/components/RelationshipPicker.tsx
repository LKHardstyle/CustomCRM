import {
  EXCLUSIVE_RELATIONSHIPS,
  RELATIONSHIPS,
  relationshipLabels,
  type Relationship,
} from "@customcrm/shared";
import { useId, type ReactElement } from "react";

interface Props {
  /** The chosen Relationships, in the app's fixed order. */
  value: readonly Relationship[];
  onChange: (value: Relationship[]) => void;
  error: string | undefined;
}

type Group = (typeof EXCLUSIVE_RELATIONSHIPS)[number];

/** How the picker names each group a Company has at most one of, by the group's first value. */
const GROUP_LABELS: Record<Group[0], string> = {
  prospect: "As a customer",
  supplier: "As a supplier",
};

/** A group shown as radio buttons, or a Relationship in no group shown as a checkbox. */
type Item = { group: Group } | { single: Relationship };

/** The Relationships in no group: each one is a checkbox of its own. */
const FREE_STANDING: readonly Relationship[] = RELATIONSHIPS.filter(
  (r) => !EXCLUSIVE_RELATIONSHIPS.some((group: readonly Relationship[]) => group.includes(r)),
);

/**
 * What the picker shows, in the app's fixed order: each group where its first value falls, each
 * free-standing Relationship where it falls.
 */
const ITEMS: readonly Item[] = RELATIONSHIPS.flatMap<Item>((r) => {
  const group = EXCLUSIVE_RELATIONSHIPS.find((g) => g[0] === r);
  if (group !== undefined) return [{ group }];
  return FREE_STANDING.includes(r) ? [{ single: r }] : [];
});

/**
 * Chooses a Company's Relationships. Each group a Company has at most one of is a set of radio
 * buttons, with "None", so a forbidden combination can't be picked; a Relationship in no group is
 * a checkbox.
 */
export function RelationshipPicker({ value, onChange, error }: Props): ReactElement {
  const errorId = useId();

  /** `value` with `group` replaced by `chosen` (or nothing), in the app's fixed order. */
  function withChoice(group: readonly Relationship[], chosen: Relationship | undefined) {
    const kept = value.filter((r) => !group.includes(r));
    return RELATIONSHIPS.filter((r) => kept.includes(r) || r === chosen);
  }

  return (
    <fieldset className="checkboxes" aria-describedby={error === undefined ? undefined : errorId}>
      <legend>Relationships</legend>
      {ITEMS.map((item) => {
        if ("group" in item) {
          const { group } = item;
          return (
            <OneOf
              key={group[0]}
              label={GROUP_LABELS[group[0]]}
              group={group}
              value={value}
              onChange={(chosen) => {
                onChange(withChoice(group, chosen));
              }}
            />
          );
        }
        const { single } = item;
        return (
          <label key={single} className="checkbox">
            <input
              type="checkbox"
              checked={value.includes(single)}
              onChange={(event) => {
                onChange(withChoice([single], event.target.checked ? single : undefined));
              }}
            />{" "}
            {relationshipLabels[single]}
          </label>
        );
      })}
      {error === undefined ? null : (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** Radio buttons for a group a Company has at most one of, with "None". */
function OneOf({
  label,
  group,
  value,
  onChange,
}: {
  label: string;
  group: readonly Relationship[];
  value: readonly Relationship[];
  onChange: (chosen: Relationship | undefined) => void;
}): ReactElement {
  const name = useId();
  const labelId = useId();
  const chosen = group.find((r) => value.includes(r));
  return (
    <div role="radiogroup" aria-labelledby={labelId}>
      <span id={labelId}>{label}</span>
      <label className="checkbox">
        <input
          type="radio"
          name={name}
          value=""
          checked={chosen === undefined}
          onChange={() => {
            onChange(undefined);
          }}
        />{" "}
        None
      </label>
      {group.map((r) => (
        <label key={r} className="checkbox">
          <input
            type="radio"
            name={name}
            value={r}
            checked={chosen === r}
            onChange={() => {
              onChange(r);
            }}
          />{" "}
          {relationshipLabels[r]}
        </label>
      ))}
    </div>
  );
}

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

const [CUSTOMER_SIDE, SUPPLIER_SIDE] = EXCLUSIVE_RELATIONSHIPS;

/**
 * Chooses a Company's Relationships. Each group a Company has at most one of is a set of radio
 * buttons, with "None", so a forbidden combination can't be picked; Partner is a checkbox.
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
      <OneOf
        label="As a customer"
        group={CUSTOMER_SIDE}
        value={value}
        onChange={(chosen) => {
          onChange(withChoice(CUSTOMER_SIDE, chosen));
        }}
      />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={value.includes("partner")}
          onChange={(event) => {
            onChange(withChoice(["partner"], event.target.checked ? "partner" : undefined));
          }}
        />{" "}
        {relationshipLabels.partner}
      </label>
      <OneOf
        label="As a supplier"
        group={SUPPLIER_SIDE}
        value={value}
        onChange={(chosen) => {
          onChange(withChoice(SUPPLIER_SIDE, chosen));
        }}
      />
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

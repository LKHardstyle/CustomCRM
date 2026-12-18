import { relationshipLabels, type Relationship } from "@customcrm/shared";
import { Fragment, type ReactElement } from "react";

/**
 * A Company's Relationships as one line of names, each still set by hand marked as such (ADR
 * 0007), or "Not set" if it has none.
 */
export function RelationshipsSetByHand({
  relationships,
  setByHand,
}: {
  relationships: readonly Relationship[];
  setByHand: readonly Relationship[];
}): ReactElement {
  if (relationships.length === 0) return <>Not set</>;
  return (
    <>
      {relationships.map((value, index) => (
        <Fragment key={value}>
          {index > 0 ? ", " : null}
          {relationshipLabels[value]}
          {setByHand.includes(value) ? <span className="marker"> (set by hand)</span> : null}
        </Fragment>
      ))}
    </>
  );
}

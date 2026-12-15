import { hasAdminPowersEverywhere, type CompanyOwner, type User } from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
import { useId, type ReactElement } from "react";
import { api } from "../api.ts";
import { ownerName } from "../owners.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";

interface Props {
  /** The signed-in User. A Member is never offered themselves unless already an Owner. */
  me: User;
  /** The Company's Owners when the form opened. */
  initial: readonly CompanyOwner[];
  /** The ticked Owners, by id, with how to name them. */
  ticked: ReadonlyMap<string, string>;
  onToggle: (id: string, name: string) => void;
  error: string | undefined;
}

/**
 * Chooses a Company's Owners from the active Users. Owners who aren't offered, such as one who has
 * lost access since, stay ticked until unticked.
 */
export function OwnerPicker({ me, initial, ticked, onToggle, error }: Props): ReactElement {
  const errorId = useId();
  const users = useQuery({
    queryKey: ["users"],
    queryFn: ({ signal }) => api.listUsers({}, signal),
  });
  const wasOwner = initial.some((owner) => owner.id === me.id);
  const offered = (users.data?.items ?? []).filter(
    (user) => user.id !== me.id || wasOwner || hasAdminPowersEverywhere(me.role),
  );
  const offeredIds = new Set(offered.map((user) => user.id));

  return (
    <fieldset className="checkboxes" aria-describedby={error === undefined ? undefined : errorId}>
      <legend>Owners</legend>
      {users.isError ? <ErrorMessage message="Could not load Users." /> : null}
      {users.isPending
        ? null
        : initial
            .filter((owner) => !offeredIds.has(owner.id))
            .map((owner) => (
              <OwnerCheckbox
                key={owner.id}
                label={ownerName(owner)}
                checked={ticked.has(owner.id)}
                onChange={() => {
                  onToggle(owner.id, ownerName(owner));
                }}
              />
            ))}
      {offered.map((user) => (
        <OwnerCheckbox
          key={user.id}
          label={user.displayName}
          checked={ticked.has(user.id)}
          onChange={() => {
            onToggle(user.id, user.displayName);
          }}
        />
      ))}
      {error === undefined ? null : (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </fieldset>
  );
}

function OwnerCheckbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}): ReactElement {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={onChange} /> {label}
    </label>
  );
}

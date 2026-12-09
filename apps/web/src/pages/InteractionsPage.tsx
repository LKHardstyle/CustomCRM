import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, type ReactElement } from "react";
import { api } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { InteractionList } from "../components/InteractionList.tsx";
import { useSignedInUser } from "../signedInUser.ts";

/**
 * "My Interactions": the Interactions a User took part in, newest first; or with `unanswered` the
 * Unanswered ones, oldest first, so the longest waiting comes first. The signed-in User's by
 * default, with a choice of any User, Deactivated Users included and marked, so anyone can pick
 * up a colleague's work.
 */
export function InteractionsPage({
  userId,
  unanswered = false,
}: {
  userId: string | undefined;
  unanswered?: boolean;
}): ReactElement {
  const me = useSignedInUser();
  const navigate = useNavigate();
  const pickerId = useId();
  const shown = userId ?? me.id;
  const users = useQuery({
    queryKey: ["users", { includeDeactivated: true }],
    queryFn: ({ signal }) => api.listUsers({ includeDeactivated: true }, signal),
  });
  const choices = users.data?.items ?? [
    { id: me.id, displayName: me.displayName, deactivated: false },
  ];
  const name = users.data?.items.find((user) => user.id === shown)?.displayName;
  const what = unanswered ? "Unanswered Interactions" : "Interactions";

  return (
    <>
      <header className="page-header">
        <h1>{shown === me.id ? `My ${what}` : `${name ?? "A User"}'s ${what}`}</h1>
        <div className="field">
          <label htmlFor={pickerId}>User</label>
          <select
            id={pickerId}
            value={shown}
            onChange={(event) => {
              const chosen = event.target.value;
              void navigate({
                to: unanswered ? "/unanswered" : "/interactions",
                search: chosen === me.id ? {} : { user: chosen },
              });
            }}
          >
            {choices.map((user) => (
              <option key={user.id} value={user.id}>
                {user.deactivated ? `${user.displayName} (no longer has access)` : user.displayName}
              </option>
            ))}
          </select>
        </div>
      </header>
      <ErrorMessage message={users.isError ? "Could not load Users." : undefined} />
      <InteractionList key={shown} of={unanswered ? "unanswered" : "user"} userId={shown} />
    </>
  );
}

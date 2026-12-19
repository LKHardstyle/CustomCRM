import { hasAdminPowersEverywhere, roleLabels } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useId, type ReactElement } from "react";
import { api } from "../api.ts";
import { localDate } from "../follow-ups.ts";
import { mayUseArchivedView, OwnedCompaniesContext, SignedInUserContext } from "../signedInUser.ts";
import { useSession } from "../useSession.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HeaderSearch } from "./HeaderSearch.tsx";

/** Where sign-in starts; the API brings the User back to `returnTo` afterwards. */
export function signInUrl(returnTo: string): string {
  return `/api/auth/sign-in?${new URLSearchParams({ returnTo }).toString()}`;
}

/**
 * "My Follow-ups", with how many of the signed-in User's are due today or overdue by the browser's
 * date. Only shown signed in, so it never asks the API without a session.
 */
function FollowUpsLink(): ReactElement {
  const today = localDate(new Date());
  const count = useQuery({
    queryKey: ["follow-ups", "count", today],
    queryFn: ({ signal }) => api.followUpCount({ today }, signal),
  });
  const due = count.data?.count ?? 0;
  return (
    <Link to="/follow-ups">
      My Follow-ups
      {due > 0 ? (
        <span className="badge" aria-label={`${String(due)} due`}>
          {" "}
          {due}
        </span>
      ) : null}
    </Link>
  );
}

/** Shown over the page once any request answers 401 after the User was signed in. */
function SessionEndedDialog({ onSignIn }: { onSignIn: () => void }): ReactElement {
  const messageId = useId();
  return (
    <div className="overlay">
      <div role="alertdialog" aria-modal="true" aria-labelledby={messageId} className="card dialog">
        <p id={messageId}>Your session has ended, sign in again.</p>
        <p className="muted">Changes you hadn&apos;t saved are lost.</p>
        <div className="actions">
          <button type="button" autoFocus onClick={onSignIn}>
            Sign in again
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Shell for every page that needs a signed-in User: shows who is signed in, with a sign-out
 * button. Without a session the User is sent to sign in and comes back to this page.
 * Nothing inside renders (or calls the API) until the session is confirmed.
 * Once signed in, it warns before the idle limit, and when the session has ended it says so
 * and offers to sign in again, back to the same page.
 */
export function SignedInLayout({ leave }: { leave: (url: string) => void }): ReactElement {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSession();
  // Never signed in on this page: go straight to sign-in.
  const signedOut = session.state === "signed-out";

  const signInAgain = useCallback(() => {
    leave(signInUrl(location.href));
  }, [leave, location.href]);

  useEffect(() => {
    if (signedOut) signInAgain();
  }, [signedOut, signInAgain]);

  const signOut = useMutation({
    mutationFn: api.signOut,
    onSuccess: async () => {
      await navigate({ to: "/signed-out" });
      queryClient.clear();
    },
  });

  if (session.state !== "active") {
    return (
      <main>
        {session.state === "unreachable" ? (
          <ErrorMessage message="The CRM could not be reached. Please try again." />
        ) : (
          <p className="muted">Loading…</p>
        )}
      </main>
    );
  }

  const { user, ownedCompanyIds } = session;
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          CustomCRM
        </Link>
        <Link to="/interactions">My Interactions</Link>
        <Link to="/unanswered">Unanswered</Link>
        <FollowUpsLink />
        <Link to="/pipeline">Pipeline</Link>
        {mayUseArchivedView(user, ownedCompanyIds) ? <Link to="/archived">Archived</Link> : null}
        {hasAdminPowersEverywhere(user.role) ? <Link to="/admin">Admin settings</Link> : null}
        <HeaderSearch isAdmin={hasAdminPowersEverywhere(user.role)} />
        <span className="who">
          <span>{user.displayName}</span>
          <span className="role">{roleLabels[user.role]}</span>
        </span>
        <button
          type="button"
          className="secondary"
          disabled={signOut.isPending}
          onClick={() => {
            signOut.mutate();
          }}
        >
          Sign out
        </button>
      </header>
      {session.warning ? (
        <p role="status" className="idle-warning">
          Your session will end soon because nothing has happened for almost an hour. Continue
          working to stay signed in.
        </p>
      ) : null}
      {session.ended ? <SessionEndedDialog onSignIn={signInAgain} /> : null}
      <main>
        <SignedInUserContext value={user}>
          <OwnedCompaniesContext value={ownedCompanyIds}>
            <Outlet />
          </OwnedCompaniesContext>
        </SignedInUserContext>
      </main>
    </>
  );
}

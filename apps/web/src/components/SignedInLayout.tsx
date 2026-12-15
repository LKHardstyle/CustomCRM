import { roleLabels } from "@customcrm/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useId, type ReactElement } from "react";
import { api } from "../api.ts";
import { mayUseArchivedView, OwnedCompaniesContext, SignedInUserContext } from "../signedInUser.ts";
import { useSession } from "../useSession.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";

/** Where sign-in starts; the API brings the User back to `returnTo` afterwards. */
export function signInUrl(returnTo: string): string {
  return `/api/auth/sign-in?${new URLSearchParams({ returnTo }).toString()}`;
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
        {mayUseArchivedView(user, ownedCompanyIds) ? <Link to="/archived">Archived</Link> : null}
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

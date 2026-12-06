import { roleLabels } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, type ReactElement } from "react";
import { api, ApiError } from "../api.ts";
import { SignedInUserContext } from "../signedInUser.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";

/** Where sign-in starts; the API brings the User back to `returnTo` afterwards. */
export function signInUrl(returnTo: string): string {
  return `/api/auth/sign-in?${new URLSearchParams({ returnTo }).toString()}`;
}

/**
 * Shell for every page that needs a signed-in User: shows who is signed in, with a sign-out
 * button. Without a session the User is sent to sign in and comes back to this page.
 * Nothing inside renders (or calls the API) until the session is confirmed.
 */
export function SignedInLayout({ leave }: { leave: (url: string) => void }): ReactElement {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const session = useQuery({
    queryKey: ["session"],
    queryFn: ({ signal }) => api.me(signal),
    retry: false,
  });
  const signedOut = session.error instanceof ApiError && session.error.status === 401;

  useEffect(() => {
    if (signedOut) leave(signInUrl(location.href));
  }, [signedOut, leave, location.href]);

  const signOut = useMutation({
    mutationFn: api.signOut,
    onSuccess: async () => {
      await navigate({ to: "/signed-out" });
      queryClient.clear();
    },
  });

  if (session.data === undefined) {
    return (
      <main>
        {session.isError && !signedOut ? (
          <ErrorMessage message="The CRM could not be reached. Please try again." />
        ) : (
          <p className="muted">Loading…</p>
        )}
      </main>
    );
  }

  const { user } = session.data;
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          CustomCRM
        </Link>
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
      <main>
        <SignedInUserContext value={user}>
          <Outlet />
        </SignedInUserContext>
      </main>
    </>
  );
}

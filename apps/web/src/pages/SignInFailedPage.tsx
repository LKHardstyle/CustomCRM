import { safeReturnPath } from "@customcrm/shared";
import type { ReactElement } from "react";
import { signInUrl } from "../components/SignedInLayout.tsx";

/** Where sign-in ends when it was cancelled, timed out or failed at Entra. */
export function SignInFailedPage({ returnTo }: { returnTo: string | undefined }): ReactElement {
  return (
    <main>
      <section className="card">
        <h1>Sign-in failed</h1>
        <p>
          Signing in didn&apos;t complete. It may have been cancelled or taken too long. Please try
          again. If it keeps failing, contact IT.
        </p>
        {/* A full page load: sign-in starts at the API, not inside the app. */}
        <a href={signInUrl(safeReturnPath(returnTo))}>Try again</a>
      </section>
    </main>
  );
}

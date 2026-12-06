import type { ReactElement } from "react";

export function SignedOutPage(): ReactElement {
  return (
    <main>
      <section className="card">
        <h1>Signed out</h1>
        <p>You have signed out.</p>
        {/* A full page load: sign-in starts at the API, not inside the app. */}
        <a href="/api/auth/sign-in">Sign in again</a>
      </section>
    </main>
  );
}

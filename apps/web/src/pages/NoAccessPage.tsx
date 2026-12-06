import type { ReactElement } from "react";

/** Where Entra sign-in ends for someone who isn't in the CRM's Entra group. */
export function NoAccessPage(): ReactElement {
  return (
    <main>
      <section className="card">
        <h1>No access to the CRM</h1>
        <p>
          You signed in, but your company account hasn&apos;t been given access to the CRM. If you
          need it, please contact IT and ask to be added.
        </p>
      </section>
    </main>
  );
}

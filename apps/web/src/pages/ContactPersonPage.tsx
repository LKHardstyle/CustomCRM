import type { ContactPerson } from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { FollowUpList } from "../components/FollowUpList.tsx";
import { HistoryList } from "../components/HistoryList.tsx";
import { InteractionList } from "../components/InteractionList.tsx";
import { Tabs } from "../components/Tabs.tsx";

/**
 * A Contact person's own page: their details, their Interactions, their Follow-ups and their
 * History.
 */
export function ContactPersonPage({ contactPersonId }: { contactPersonId: string }): ReactElement {
  const contactPerson = useQuery({
    queryKey: ["contact-person", contactPersonId],
    queryFn: ({ signal }) => api.getContactPerson(contactPersonId, signal),
    retry: (count, error) => !isApiProblem(error, "not-found") && count < 1,
  });

  if (contactPerson.isPending) return <p>Loading…</p>;
  if (contactPerson.isError) {
    const missing = isApiProblem(contactPerson.error, "not-found");
    return (
      <section>
        <ErrorMessage
          message={
            missing ? "This Contact person does not exist or was archived." : "Could not load."
          }
        />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }
  return <ContactPersonDetails contactPerson={contactPerson.data} />;
}

function ContactPersonDetails({ contactPerson }: { contactPerson: ContactPerson }): ReactElement {
  const company = useQuery({
    queryKey: ["company", contactPerson.companyId],
    queryFn: ({ signal }) => api.getCompany(contactPerson.companyId, signal),
  });
  const companyLink =
    company.data === undefined ? (
      "…"
    ) : (
      <Link to="/companies/$companyId" params={{ companyId: company.data.id }}>
        {company.data.name}
      </Link>
    );

  return (
    <section>
      <p>
        <Link to="/companies/$companyId" params={{ companyId: contactPerson.companyId }}>
          ← Company
        </Link>
      </p>
      <header className="page-header">
        <h1>
          {contactPerson.firstName} {contactPerson.lastName}
        </h1>
      </header>
      <Tabs
        tabs={[
          {
            label: "Details",
            content: () => (
              <dl className="card details">
                <dt>Company</dt>
                <dd>{companyLink}</dd>
                <dt>Job title</dt>
                <dd>{contactPerson.jobTitle ?? "–"}</dd>
                <dt>Email</dt>
                <dd>{contactPerson.email ?? "–"}</dd>
                <dt>Phone</dt>
                <dd>{contactPerson.phone ?? "–"}</dd>
              </dl>
            ),
          },
          {
            label: "Interactions",
            content: () => (
              <InteractionList
                of="contact-person"
                contactPerson={contactPerson}
                company={{ id: contactPerson.companyId, name: company.data?.name }}
              />
            ),
          },
          {
            label: "Follow-ups",
            content: () => (
              <FollowUpList
                of="contact-person"
                contactPerson={contactPerson}
                company={{ id: contactPerson.companyId, name: company.data?.name }}
              />
            ),
          },
          {
            label: "History",
            content: () => <HistoryList contactPersonId={contactPerson.id} />,
          },
        ]}
      />
    </section>
  );
}

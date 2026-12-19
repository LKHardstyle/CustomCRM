import type { Company, ContactPerson } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { ArchiveDialog } from "../components/ArchiveDialog.tsx";
import { CompanyForm } from "../components/CompanyForm.tsx";
import { CompanyPicker } from "../components/CompanyPicker.tsx";
import { ContractList } from "../components/ContractList.tsx";
import { DealList } from "../components/DealList.tsx";
import { ContactPersonForm } from "../components/ContactPersonForm.tsx";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { FollowUpList } from "../components/FollowUpList.tsx";
import { HistoryList } from "../components/HistoryList.tsx";
import { InteractionList } from "../components/InteractionList.tsx";
import { noteBody } from "../components/NoteField.tsx";
import { Tabs } from "../components/Tabs.tsx";
import { toFailure } from "../forms.ts";
import { ownerNames } from "../owners.ts";
import { RelationshipsSetByHand } from "../components/RelationshipsSetByHand.tsx";
import { useMayArchiveAt } from "../signedInUser.ts";

/**
 * The Deal, Contract, Follow-up or Interaction the page shows, opening its tab: a link from the
 * History or a search result names it.
 */
export interface Shown {
  deal?: string | undefined;
  contract?: string | undefined;
  followUp?: string | undefined;
  interaction?: string | undefined;
}

export function CompanyPage({
  companyId,
  shown = {},
}: {
  companyId: string;
  shown?: Shown;
}): ReactElement {
  const company = useQuery({
    queryKey: ["company", companyId],
    queryFn: ({ signal }) => api.getCompany(companyId, signal),
    retry: (count, error) => !isApiProblem(error, "not-found") && count < 1,
  });

  if (company.isPending) return <p>Loading…</p>;
  if (company.isError) {
    const missing = isApiProblem(company.error, "not-found");
    return (
      <section>
        <ErrorMessage
          message={missing ? "This company does not exist or was archived." : "Could not load."}
        />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }
  return <CompanyDetails company={company.data} shown={shown} />;
}

function CompanyDetails({ company, shown }: { company: Company; shown: Shown }): ReactElement {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["company", company.id] });
    await queryClient.invalidateQueries({ queryKey: ["companies"] });
    await queryClient.invalidateQueries({ queryKey: ["history"] });
    // The Owners may have changed, and with them where the User may archive.
    await queryClient.invalidateQueries({ queryKey: ["session"] });
  };

  const update = useMutation({
    mutationFn: (values: Parameters<typeof api.createCompany>[0]) =>
      api.updateCompany(company.id, { ...values, version: company.version }),
    onSuccess: async () => {
      setEditing(false);
      await refresh();
    },
    onError: async (err) => {
      if (isApiProblem(err, "stale-version")) await refresh();
    },
  });

  const canArchive = useMayArchiveAt(company.id);
  const [archiving, setArchiving] = useState(false);
  const archive = useMutation({
    mutationFn: (note: string) =>
      api.archiveCompany(company.id, { version: company.version, ...noteBody(note) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["companies"] });
      await navigate({ to: "/" });
    },
    onError: refresh,
  });

  return (
    <section>
      <p>
        <Link to="/">← Companies</Link>
      </p>
      <header className="page-header">
        <h1>{company.name}</h1>
        {editing ? null : (
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setEditing(true);
              }}
            >
              Edit
            </button>
            {canArchive ? (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  archive.reset();
                  setArchiving(true);
                }}
              >
                Archive
              </button>
            ) : null}
          </div>
        )}
      </header>
      {archiving ? (
        <ArchiveDialog
          title={`Archive ${company.name}?`}
          archive={archive}
          onClose={() => {
            setArchiving(false);
          }}
        >
          <p>
            {archivedAlongWithSentence(company.contactPersonCount)} Its Interactions and Follow-ups
            are archived along with it too.
          </p>
        </ArchiveDialog>
      ) : null}

      <CompanyFacts
        company={company}
        editing={editing}
        setEditing={setEditing}
        update={update.mutateAsync}
      />
      <Tabs
        // Following a link to a Deal, Contract, Follow-up or Interaction opens its tab, even from
        // this page's History.
        key={shown.deal ?? shown.contract ?? shown.followUp ?? shown.interaction ?? ""}
        initial={
          shown.deal !== undefined
            ? "Deals"
            : shown.contract !== undefined
              ? "Contracts"
              : shown.followUp !== undefined
                ? "Follow-ups"
                : shown.interaction !== undefined
                  ? "Interactions"
                  : undefined
        }
        tabs={[
          { label: "Contact persons", content: () => <ContactPersons company={company} /> },
          {
            label: "Interactions",
            content: () => (
              <InteractionList
                of="company"
                company={{ id: company.id, name: company.name }}
                shown={shown.interaction}
              />
            ),
          },
          {
            label: "Follow-ups",
            content: () => (
              <FollowUpList
                of="company"
                company={{ id: company.id, name: company.name }}
                shown={shown.followUp}
              />
            ),
          },
          {
            label: "Deals",
            content: () => (
              <DealList company={{ id: company.id, name: company.name }} shown={shown.deal} />
            ),
          },
          {
            label: "Contracts",
            content: () => (
              <ContractList
                company={{ id: company.id, name: company.name }}
                shown={shown.contract}
              />
            ),
          },
          { label: "History", content: () => <HistoryList companyId={company.id} /> },
        ]}
      />
    </section>
  );
}

function CompanyFacts({
  company,
  editing,
  setEditing,
  update,
}: {
  company: Company;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  update: (values: Parameters<typeof api.createCompany>[0]) => Promise<unknown>;
}): ReactElement {
  const address = [
    company.street,
    [company.postalCode, company.city].filter(Boolean).join(" "),
    company.countryCode,
  ]
    .filter((part) => part !== null && part !== "")
    .join(", ");

  return editing ? (
    <div className="card">
      <CompanyForm
        company={company}
        submitLabel="Save company"
        onSubmit={update}
        onCancel={() => {
          setEditing(false);
        }}
      />
    </div>
  ) : (
    <dl className="card details">
      <dt>Relationships</dt>
      <dd>
        <RelationshipsSetByHand
          relationships={company.relationships}
          setByHand={company.relationshipsSetByHand}
        />
      </dd>
      <dd className="hint">
        Relationships follow from this company&apos;s Deals and Contracts.
        {company.relationshipsSetByHand.length > 0
          ? " Those set by hand stay until a Deal or Contract decides them."
          : null}
      </dd>
      <dt>Owners</dt>
      <dd>{company.owners.length === 0 ? "None" : ownerNames(company.owners)}</dd>
      <dt>Legal name</dt>
      <dd>{company.legalName ?? "–"}</dd>
      <dt>VAT ID</dt>
      <dd>{company.vatId ?? "–"}</dd>
      <dt>Website</dt>
      <dd>
        {company.website === null ? (
          "–"
        ) : (
          <a href={company.website} target="_blank" rel="noopener noreferrer">
            {company.website}
          </a>
        )}
      </dd>
      <dt>Address</dt>
      <dd>{address === "" ? "–" : address}</dd>
    </dl>
  );
}

function ContactPersons({ company }: { company: Company }): ReactElement {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);

  const contactPersons = useQuery({
    queryKey: ["contact-persons", company.id],
    queryFn: ({ signal }) => api.listContactPersons(company.id, { limit: 100 }, signal),
  });

  const create = useMutation({
    mutationFn: (values: Parameters<typeof api.createContactPerson>[1]) =>
      api.createContactPerson(company.id, values),
    onSuccess: async () => {
      setAdding(false);
      await invalidateContacts(queryClient);
    },
  });

  return (
    <section>
      <header className="page-header">
        <h2>Contact persons ({contactPersons.data?.total ?? company.contactPersonCount})</h2>
        {adding ? null : (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
            }}
          >
            Add Contact person
          </button>
        )}
      </header>

      {adding ? (
        <div className="card">
          <ContactPersonForm
            submitLabel="Add Contact person"
            onSubmit={(values) => create.mutateAsync(values)}
            onCancel={() => {
              setAdding(false);
            }}
          />
        </div>
      ) : null}

      <ErrorMessage
        message={contactPersons.isError ? "Could not load Contact persons." : undefined}
      />
      <ul className="contact-persons">
        {contactPersons.data?.items.map((contactPerson) => (
          <ContactPersonRow key={contactPerson.id} contactPerson={contactPerson} />
        ))}
      </ul>
      {contactPersons.data !== undefined &&
      contactPersons.data.total > contactPersons.data.items.length ? (
        <p>Showing the first {contactPersons.data.items.length} Contact persons.</p>
      ) : null}
    </section>
  );
}

async function invalidateContacts(queryClient: ReturnType<typeof useQueryClient>): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["contact-persons"] }),
    queryClient.invalidateQueries({ queryKey: ["company"] }),
    queryClient.invalidateQueries({ queryKey: ["companies"] }),
    queryClient.invalidateQueries({ queryKey: ["history"] }),
  ]);
}

function ContactPersonRow({ contactPerson }: { contactPerson: ContactPerson }): ReactElement {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"view" | "edit" | "move">("view");
  const [error, setError] = useState<string | undefined>();

  const update = useMutation({
    mutationFn: (values: Parameters<typeof api.updateContactPerson>[1]) =>
      api.updateContactPerson(contactPerson.id, values),
    onSuccess: async () => {
      setMode("view");
      setError(undefined);
      await invalidateContacts(queryClient);
    },
    onError: async (err) => {
      setError(toFailure(err).message);
      if (isApiProblem(err, "stale-version")) await invalidateContacts(queryClient);
    },
  });

  const canArchive = useMayArchiveAt(contactPerson.companyId);
  const [archiving, setArchiving] = useState(false);
  const archive = useMutation({
    mutationFn: (note: string) =>
      api.archiveContactPerson(contactPerson.id, {
        version: contactPerson.version,
        ...noteBody(note),
      }),
    onSuccess: () => invalidateContacts(queryClient),
    onError: () => invalidateContacts(queryClient),
  });

  const name = `${contactPerson.firstName} ${contactPerson.lastName}`;

  return (
    <li className="card">
      {mode === "edit" ? (
        <ContactPersonForm
          contactPerson={contactPerson}
          submitLabel="Save Contact person"
          onSubmit={(values) => update.mutateAsync({ ...values, version: contactPerson.version })}
          onCancel={() => {
            setMode("view");
          }}
        />
      ) : (
        <div className="contact-person">
          <div>
            <strong>
              <Link
                to="/contact-persons/$contactPersonId"
                params={{ contactPersonId: contactPerson.id }}
              >
                {name}
              </Link>
            </strong>
            {contactPerson.jobTitle === null ? null : <span> · {contactPerson.jobTitle}</span>}
            <div className="muted">
              {[contactPerson.email, contactPerson.phone].filter((v) => v !== null).join(" · ")}
            </div>
          </div>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMode("edit");
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMode(mode === "move" ? "view" : "move");
              }}
            >
              Move
            </button>
            {canArchive ? (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  archive.reset();
                  setArchiving(true);
                }}
              >
                Archive
              </button>
            ) : null}
          </div>
        </div>
      )}
      {archiving ? (
        <ArchiveDialog
          title={`Archive ${name}?`}
          archive={archive}
          onClose={() => {
            setArchiving(false);
          }}
        >
          <p>An Admin or an Owner of this Company can restore them from the Archived view.</p>
        </ArchiveDialog>
      ) : null}
      {mode === "move" ? (
        <CompanyPicker
          label="Move to company"
          excludeId={contactPerson.companyId}
          onPick={(companyId, companyName) => {
            if (window.confirm(`Move ${name} to ${companyName}?`)) {
              update.mutate({ companyId, version: contactPerson.version });
            }
          }}
        />
      ) : null}
      {mode === "edit" ? null : <ErrorMessage message={error} />}
    </li>
  );
}

/** Says who is archived along with a Company of `count` active Contact persons. */
function archivedAlongWithSentence(count: number): string {
  if (count === 0) return "No active Contact persons work there.";
  return count === 1
    ? "1 Contact person is archived along with it."
    : `${String(count)} Contact persons are archived along with it.`;
}

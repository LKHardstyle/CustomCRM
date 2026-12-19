import type {
  ArchivedCompany,
  ArchivedContactPerson,
  ArchivedContract,
  ArchivedDeal,
  ArchivedFollowUp,
  ArchivedInteraction,
} from "@customcrm/shared";
import { isProblem, searchKindLabels, type SearchKind } from "@customcrm/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, type ReactElement, type ReactNode } from "react";
import { api, ApiError, isApiProblem } from "../api.ts";
import { invalidate } from "../invalidate.ts";
import { CompanyPicker } from "../components/CompanyPicker.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { followUpPeople } from "../components/FollowUpList.tsx";
import { HistoryList } from "../components/HistoryList.tsx";
import { NoteField, noteBody } from "../components/NoteField.tsx";
import { Tabs } from "../components/Tabs.tsx";
import { contractHeading } from "../contracts.ts";
import { dealStanding } from "../deals.ts";
import { formatDueDate } from "../follow-ups.ts";
import { failureMessage } from "../forms.ts";
import { interactionHeading } from "../interactions.ts";
import { formatPrice } from "../money.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { relationshipNames } from "../relationships.ts";
import { useMayUseArchivedView } from "../signedInUser.ts";
import { useDebounced } from "../useDebounced.ts";

const moment = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/**
 * What was just restored, with a link to it (for an Interaction, a Follow-up, a Deal or a
 * Contract, to its Company).
 */
type Restored = { name: string } & (
  | { companyId: string }
  | { contactPersonId: string }
  /** For an Interaction, a Follow-up, a Deal or a Contract, its Company, where it is listed again. */
  | { listedAt: { id: string; name: string } }
);

/**
 * The Archived view: archived records, their History, and restoring them. For Admins, and for
 * Members who own a Company, who see only their Companies' records (the API lists only those).
 * It opens on the tab of `kind`, whose search box, if it has one, starts with `search`.
 */
export function ArchivedPage({
  kind,
  search,
}: {
  kind?: SearchKind | undefined;
  search?: string | undefined;
}): ReactElement {
  const canRestore = useMayUseArchivedView();
  const initial = kind === undefined ? undefined : searchKindLabels[kind];
  /** What the search box of the tab called `label` starts with. */
  const searchOf = (label: string): string => (label === initial ? (search ?? "") : "");
  const [restored, setRestored] = useState<Restored | undefined>();

  if (!canRestore) {
    return (
      <section>
        <h1>Archived</h1>
        <ErrorMessage message="Only an Admin or an Owner of a Company can see archived records and restore them." />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }

  return (
    <section>
      <header className="page-header">
        <h1>Archived</h1>
      </header>
      {restored === undefined ? null : (
        <p role="status">
          {restored.name} was restored.{" "}
          {"companyId" in restored ? (
            <Link to="/companies/$companyId" params={{ companyId: restored.companyId }}>
              Open it
            </Link>
          ) : "listedAt" in restored ? (
            <Link to="/companies/$companyId" params={{ companyId: restored.listedAt.id }}>
              Open {restored.listedAt.name}
            </Link>
          ) : (
            <Link
              to="/contact-persons/$contactPersonId"
              params={{ contactPersonId: restored.contactPersonId }}
            >
              Open it
            </Link>
          )}
        </p>
      )}
      <Tabs
        initial={initial}
        tabs={[
          {
            label: "Companies",
            content: () => (
              <ArchivedCompanies initialSearch={searchOf("Companies")} onRestored={setRestored} />
            ),
          },
          {
            label: "Contact persons",
            content: () => (
              <ArchivedContactPersons
                initialSearch={searchOf("Contact persons")}
                onRestored={setRestored}
              />
            ),
          },
          {
            label: "Interactions",
            content: () => <ArchivedInteractions onRestored={setRestored} />,
          },
          {
            label: "Follow-ups",
            content: () => <ArchivedFollowUps onRestored={setRestored} />,
          },
          {
            label: "Deals",
            content: () => <ArchivedDeals onRestored={setRestored} />,
          },
          {
            label: "Contracts",
            content: () => <ArchivedContracts onRestored={setRestored} />,
          },
        ]}
      />
    </section>
  );
}

function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <label className="search">
      <span className="visually-hidden">{label}</span>
      <input
        type="search"
        placeholder="Search"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

function ArchivedCompanies({
  initialSearch,
  onRestored,
}: {
  initialSearch: string;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const [search, setSearch] = useState(initialSearch);
  const debounced = useDebounced(search);
  const companies = useQuery({
    queryKey: ["archived", "companies", { search: debounced }],
    queryFn: ({ signal }) =>
      api.listArchivedCompanies({ search: debounced, limit: PAGE_SIZE }, signal),
    placeholderData: (previous) => previous,
  });

  return (
    <>
      <SearchBox label="Search archived companies" value={search} onChange={setSearch} />
      <ErrorMessage
        message={companies.isError ? "Could not load archived companies." : undefined}
      />
      <ul className="archived">
        {companies.data?.items.map((company) => (
          <ArchivedItem
            key={company.id}
            name={company.name}
            summary={<CompanySummary company={company} />}
            history={() => <HistoryList companyId={company.id} />}
            dialog={(close) => (
              <RestoreCompanyDialog company={company} onClose={close} onRestored={onRestored} />
            )}
          />
        ))}
      </ul>
      <ListNotice page={companies.data} empty="No archived companies found." />
    </>
  );
}

function CompanySummary({ company }: { company: ArchivedCompany }): ReactElement {
  return (
    <div className="muted">
      {[
        company.city,
        `Relationships: ${relationshipNames(company.relationships)}`,
        `archived ${moment.format(new Date(company.archivedAt))}`,
        alongWith(company.contactPersonsAlongWith),
      ]
        .filter((part) => part !== null && part !== "")
        .join(" · ")}
    </div>
  );
}

function alongWith(count: number): string {
  if (count === 0) return "";
  return count === 1
    ? "1 Contact person archived along with it"
    : `${String(count)} Contact persons archived along with it`;
}

function ArchivedContactPersons({
  initialSearch,
  onRestored,
}: {
  initialSearch: string;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const [search, setSearch] = useState(initialSearch);
  const debounced = useDebounced(search);
  const contactPersons = useQuery({
    queryKey: ["archived", "contact-persons", { search: debounced }],
    queryFn: ({ signal }) =>
      api.listArchivedContactPersons({ search: debounced, limit: PAGE_SIZE }, signal),
    placeholderData: (previous) => previous,
  });

  return (
    <>
      <SearchBox label="Search archived Contact persons" value={search} onChange={setSearch} />
      <ErrorMessage
        message={contactPersons.isError ? "Could not load archived Contact persons." : undefined}
      />
      <ul className="archived">
        {contactPersons.data?.items.map((contactPerson) => (
          <ArchivedItem
            key={contactPerson.id}
            name={`${contactPerson.firstName} ${contactPerson.lastName}`}
            summary={<ContactPersonSummary contactPerson={contactPerson} />}
            history={() => <HistoryList contactPersonId={contactPerson.id} />}
            dialog={(close) => (
              <RestoreContactPersonDialog
                contactPerson={contactPerson}
                onClose={close}
                onRestored={onRestored}
              />
            )}
          />
        ))}
      </ul>
      <ListNotice page={contactPersons.data} empty="No archived Contact persons found." />
    </>
  );
}

function ContactPersonSummary({
  contactPerson,
}: {
  contactPerson: ArchivedContactPerson;
}): ReactElement {
  const { company } = contactPerson;
  const archived = moment.format(new Date(contactPerson.archivedAt));
  return (
    <div className="muted">
      {[contactPerson.jobTitle, contactPerson.email]
        .filter((part) => part !== null)
        .concat(
          contactPerson.archivedAlongWithCompany
            ? `archived along with ${company.name} ${archived}`
            : `at ${company.name}${company.archived ? " (archived)" : ""}, archived ${archived}`,
        )
        .join(" · ")}
    </div>
  );
}

function ArchivedInteractions({
  onRestored,
}: {
  onRestored: (restored: Restored) => void;
}): ReactElement {
  // Not searchable, so every one is reachable page by page, most recently archived first.
  const interactions = useInfiniteQuery({
    queryKey: ["archived", "interactions"],
    queryFn: ({ pageParam, signal }) =>
      api.listArchivedInteractions({ limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <>
      <ErrorMessage
        message={interactions.isError ? "Could not load archived Interactions." : undefined}
      />
      <ul className="archived">
        {interactions.data?.pages
          .flatMap((page) => page.items)
          .map((interaction) => (
            <ArchivedItem
              key={interaction.id}
              name={headingText(interaction)}
              summary={<InteractionSummary interaction={interaction} />}
              history={() => <HistoryList interactionId={interaction.id} />}
              dialog={(close) => (
                <RestoreInteractionDialog
                  interaction={interaction}
                  onClose={close}
                  onRestored={onRestored}
                />
              )}
            />
          ))}
      </ul>
      {interactions.data?.pages[0]?.total === 0 ? <p>No archived Interactions found.</p> : null}
      {interactions.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={interactions.isFetchingNextPage}
          onClick={() => {
            void interactions.fetchNextPage();
          }}
        >
          Show more
        </button>
      ) : null}
    </>
  );
}

/** An Interaction's heading as one line of text, as it is shown everywhere. */
function headingText(interaction: ArchivedInteraction): string {
  const heading = interactionHeading(interaction);
  return `${heading.lead} · ${heading.moment}${heading.tail}`;
}

function InteractionSummary({ interaction }: { interaction: ArchivedInteraction }): ReactElement {
  const { company } = interaction;
  const archived = moment.format(new Date(interaction.archivedAt));
  return (
    <div className="muted">
      {interaction.archivedAlongWithCompany
        ? `archived along with ${company.name} ${archived}`
        : `archived ${archived}${company.archived ? ` · ${company.name} is archived too` : ""}`}
    </div>
  );
}

function ArchivedFollowUps({
  onRestored,
}: {
  onRestored: (restored: Restored) => void;
}): ReactElement {
  // Not searchable, so every one is reachable page by page, most recently archived first.
  const followUps = useInfiniteQuery({
    queryKey: ["archived", "follow-ups"],
    queryFn: ({ pageParam, signal }) =>
      api.listArchivedFollowUps({ limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <>
      <ErrorMessage
        message={followUps.isError ? "Could not load archived Follow-ups." : undefined}
      />
      <ul className="archived">
        {followUps.data?.pages
          .flatMap((page) => page.items)
          .map((followUp) => (
            <ArchivedItem
              key={followUp.id}
              name={followUp.description}
              summary={<FollowUpSummary followUp={followUp} />}
              history={() => <HistoryList followUpId={followUp.id} />}
              dialog={(close) => (
                <RestoreFollowUpDialog
                  followUp={followUp}
                  onClose={close}
                  onRestored={onRestored}
                />
              )}
            />
          ))}
      </ul>
      {followUps.data?.pages[0]?.total === 0 ? <p>No archived Follow-ups found.</p> : null}
      {followUps.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={followUps.isFetchingNextPage}
          onClick={() => {
            void followUps.fetchNextPage();
          }}
        >
          Show more
        </button>
      ) : null}
    </>
  );
}

function FollowUpSummary({ followUp }: { followUp: ArchivedFollowUp }): ReactElement {
  const { company } = followUp;
  const archived = moment.format(new Date(followUp.archivedAt));
  return (
    <>
      <div className="muted">
        Due {formatDueDate(followUp.dueDate)} · {followUpPeople(followUp)}
      </div>
      <div className="muted">
        {followUp.archivedAlongWithCompany
          ? `archived along with ${company.name} ${archived}`
          : `archived ${archived}${company.archived ? ` · ${company.name} is archived too` : ""}`}
      </div>
    </>
  );
}

function ArchivedDeals({ onRestored }: { onRestored: (restored: Restored) => void }): ReactElement {
  // Not searchable, so every one is reachable page by page, most recently archived first.
  const deals = useInfiniteQuery({
    queryKey: ["archived", "deals"],
    queryFn: ({ pageParam, signal }) =>
      api.listArchivedDeals({ limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <>
      <ErrorMessage message={deals.isError ? "Could not load archived Deals." : undefined} />
      <ul className="archived">
        {deals.data?.pages
          .flatMap((page) => page.items)
          .map((deal) => (
            <ArchivedItem
              key={deal.id}
              name={deal.title}
              summary={
                <>
                  <div className="muted">
                    {dealStanding(deal)} · {deal.company.name} ·{" "}
                    {formatPrice(deal.total, deal.currency)}
                  </div>
                  <ArchivedWhen record={deal} />
                </>
              }
              history={() => <HistoryList dealId={deal.id} currency={deal.currency} />}
              dialog={(close) => (
                <RestoreDialog
                  record="Deal"
                  records="Deals"
                  name={deal.title}
                  company={deal.company}
                  restore={(note) =>
                    api.restoreDeal(deal.id, { version: deal.version, ...noteBody(note) })
                  }
                  onClose={close}
                  onRestored={onRestored}
                />
              )}
            />
          ))}
      </ul>
      {deals.data?.pages[0]?.total === 0 ? <p>No archived Deals found.</p> : null}
      {deals.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={deals.isFetchingNextPage}
          onClick={() => {
            void deals.fetchNextPage();
          }}
        >
          Show more
        </button>
      ) : null}
    </>
  );
}

function ArchivedContracts({
  onRestored,
}: {
  onRestored: (restored: Restored) => void;
}): ReactElement {
  // Not searchable, so every one is reachable page by page, most recently archived first.
  const contracts = useInfiniteQuery({
    queryKey: ["archived", "contracts"],
    queryFn: ({ pageParam, signal }) =>
      api.listArchivedContracts({ limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <>
      <ErrorMessage
        message={contracts.isError ? "Could not load archived Contracts." : undefined}
      />
      <ul className="archived">
        {contracts.data?.pages
          .flatMap((page) => page.items)
          .map((contract) => (
            <ArchivedItem
              key={contract.id}
              name={contractHeading(contract)}
              summary={
                <>
                  <div className="muted">
                    {contract.company.name}
                    {contract.kind === "partnership"
                      ? null
                      : ` · ${formatPrice(contract.total, contract.currency)}`}
                  </div>
                  <ArchivedWhen record={contract} />
                </>
              }
              history={() => (
                <HistoryList
                  contractId={contract.id}
                  currency={contract.kind === "partnership" ? "" : contract.currency}
                />
              )}
              dialog={(close) => (
                <RestoreDialog
                  record="Contract"
                  records="Contracts"
                  name={contractHeading(contract)}
                  company={contract.company}
                  restore={(note) =>
                    api.restoreContract(contract.id, {
                      version: contract.version,
                      ...noteBody(note),
                    })
                  }
                  onClose={close}
                  onRestored={onRestored}
                />
              )}
            />
          ))}
      </ul>
      {contracts.data?.pages[0]?.total === 0 ? <p>No archived Contracts found.</p> : null}
      {contracts.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={contracts.isFetchingNextPage}
          onClick={() => {
            void contracts.fetchNextPage();
          }}
        >
          Show more
        </button>
      ) : null}
    </>
  );
}

/** When an archived Deal or Contract was archived, and whether along with its Company. */
function ArchivedWhen({ record }: { record: ArchivedDeal | ArchivedContract }): ReactElement {
  const { company } = record;
  const archived = moment.format(new Date(record.archivedAt));
  return (
    <div className="muted">
      {record.archivedAlongWithCompany
        ? `archived along with ${company.name} ${archived}`
        : `archived ${archived}${company.archived ? ` · ${company.name} is archived too` : ""}`}
    </div>
  );
}

/** Says when a list is empty, or shows only the most recent records. */
function ListNotice({
  page,
  empty,
}: {
  page: { items: unknown[]; total: number } | undefined;
  empty: string;
}): ReactElement | null {
  if (page === undefined) return null;
  if (page.total === 0) return <p>{empty}</p>;
  if (page.total > page.items.length) {
    return (
      <p>
        Showing the {page.items.length} most recently archived of {page.total}. Search to find
        others.
      </p>
    );
  }
  return null;
}

/** One archived record: its name, a summary, its History on request, and a Restore button. */
function ArchivedItem({
  name,
  summary,
  history,
  dialog,
}: {
  name: string;
  summary: ReactNode;
  history: () => ReactNode;
  dialog: (close: () => void) => ReactNode;
}): ReactElement {
  const nameId = useId();
  const [showHistory, setShowHistory] = useState(false);
  const [restoring, setRestoring] = useState(false);

  return (
    <li className="card" aria-labelledby={nameId}>
      <div className="contact-person">
        <div>
          <strong id={nameId}>{name}</strong>
          {summary}
        </div>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            aria-expanded={showHistory}
            onClick={() => {
              setShowHistory(!showHistory);
            }}
          >
            History
          </button>
          <button
            type="button"
            onClick={() => {
              setRestoring(true);
            }}
          >
            Restore
          </button>
        </div>
      </div>
      {showHistory ? history() : null}
      {restoring
        ? dialog(() => {
            setRestoring(false);
          })
        : null}
    </li>
  );
}

/** Restores a record: invalidates everything that may show it, and reports a failure. */
function useRestore<T>(
  restore: () => Promise<T>,
  onRestored: () => void,
): {
  mutate: () => void;
  isPending: boolean;
  error: unknown;
} {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: restore,
    onSuccess: async () => {
      onRestored();
      await invalidate(queryClient, [
        "archived",
        "companies",
        "company",
        "contact-persons",
        "contact-person",
        "contracts",
        "deals",
        "follow-ups",
        "history",
        "interactions",
      ]);
    },
    onError: async (err) => {
      // Someone else changed it, or restored it, meanwhile: show the list as it is now.
      if (isApiProblem(err, "stale-version") || isApiProblem(err, "not-found")) {
        await queryClient.invalidateQueries({ queryKey: ["archived"] });
      }
    },
  });
  return {
    mutate: () => {
      mutation.mutate();
    },
    isPending: mutation.isPending,
    error: mutation.error,
  };
}

/** Why a restore failed. A clash names the active record, with a link to sort it out. */
function RestoreFailure({ error }: { error: unknown }): ReactElement | null {
  if (error === null || error === undefined) return null;
  const problem = error instanceof ApiError ? error.problem : undefined;
  if (isProblem(problem, "restore-clash")) {
    const { clash } = problem;
    return (
      <div role="alert" className="error">
        <p>{problem.detail}</p>
        {clash.record === "company" ? (
          <Link to="/companies/$companyId" params={{ companyId: clash.id }}>
            Open {clash.name}
          </Link>
        ) : (
          <Link to="/contact-persons/$contactPersonId" params={{ contactPersonId: clash.id }}>
            Open {clash.name}
          </Link>
        )}
      </div>
    );
  }
  return <ErrorMessage message={failureMessage(error)} />;
}

function RestoreCompanyDialog({
  company,
  onClose,
  onRestored,
}: {
  company: ArchivedCompany;
  onClose: () => void;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const [note, setNote] = useState("");
  const restore = useRestore(
    () => api.restoreCompany(company.id, { version: company.version, ...noteBody(note) }),
    () => {
      onClose();
      onRestored({ name: company.name, companyId: company.id });
    },
  );
  const along = alongWith(company.contactPersonsAlongWith);

  return (
    <Dialog title={`Restore ${company.name}?`}>
      <p>
        {along === ""
          ? "No Contact persons were archived along with it."
          : `The ${along} come back too.`}{" "}
        Contact persons archived on their own stay archived.
      </p>
      <NoteField value={note} onChange={setNote} />
      <RestoreFailure error={restore.error} />
      <div className="actions">
        <button type="button" disabled={restore.isPending} onClick={restore.mutate}>
          Restore
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

function RestoreContactPersonDialog({
  contactPerson,
  onClose,
  onRestored,
}: {
  contactPerson: ArchivedContactPerson;
  onClose: () => void;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const name = `${contactPerson.firstName} ${contactPerson.lastName}`;
  const { company } = contactPerson;
  // Their own Company if it's active; otherwise the Admin chooses an active one.
  const [chosen, setChosen] = useState<{ id: string; name: string } | undefined>();
  const [note, setNote] = useState("");
  const restore = useRestore(
    () =>
      api.restoreContactPerson(contactPerson.id, {
        version: contactPerson.version,
        ...(chosen === undefined ? {} : { companyId: chosen.id }),
        ...noteBody(note),
      }),
    () => {
      onClose();
      onRestored({ name, contactPersonId: contactPerson.id });
    },
  );

  const actions = (label: string): ReactElement => (
    <div className="actions">
      <button type="button" disabled={restore.isPending} onClick={restore.mutate}>
        {label}
      </button>
      <button type="button" className="secondary" onClick={onClose}>
        Cancel
      </button>
    </div>
  );

  if (!company.archived) {
    return (
      <Dialog title={`Restore ${name} into ${company.name}?`}>
        <p>They come back at {company.name}, where they worked before.</p>
        <NoteField value={note} onChange={setNote} />
        <RestoreFailure error={restore.error} />
        {actions("Restore")}
      </Dialog>
    );
  }

  return (
    <Dialog title={`Restore ${name}`}>
      <p>
        {company.name} is archived. Choose an active company to restore {name} into.
      </p>
      <CompanyPicker
        label="Restore into company"
        onPick={(id, companyName) => {
          setChosen({ id, name: companyName });
        }}
      />
      <NoteField value={note} onChange={setNote} />
      <RestoreFailure error={restore.error} />
      {chosen === undefined ? (
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      ) : (
        actions(`Restore into ${chosen.name}`)
      )}
    </Dialog>
  );
}

function RestoreInteractionDialog({
  interaction,
  onClose,
  onRestored,
}: {
  interaction: ArchivedInteraction;
  onClose: () => void;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const { company } = interaction;
  const [note, setNote] = useState("");
  const restore = useRestore(
    () =>
      api.restoreInteraction(interaction.id, { version: interaction.version, ...noteBody(note) }),
    () => {
      onClose();
      onRestored({
        name: "The Interaction",
        listedAt: { id: company.id, name: company.name },
      });
    },
  );

  // The API refuses to restore it on its own while its Company is archived.
  if (company.archived) {
    return (
      <Dialog title="Restore this Interaction">
        <p>{headingText(interaction)}</p>
        <p>
          {company.name} is archived. Restore {company.name} first: the Interactions archived along
          with it come back with it.
        </p>
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Restore this Interaction?">
      <p>{headingText(interaction)}</p>
      <p>It comes back at {company.name}, in every list.</p>
      <NoteField value={note} onChange={setNote} />
      <RestoreFailure error={restore.error} />
      <div className="actions">
        <button type="button" disabled={restore.isPending} onClick={restore.mutate}>
          Restore
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

function RestoreFollowUpDialog({
  followUp,
  onClose,
  onRestored,
}: {
  followUp: ArchivedFollowUp;
  onClose: () => void;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const { company } = followUp;
  const [note, setNote] = useState("");
  const restore = useRestore(
    () => api.restoreFollowUp(followUp.id, { version: followUp.version, ...noteBody(note) }),
    () => {
      onClose();
      onRestored({ name: "The Follow-up", listedAt: { id: company.id, name: company.name } });
    },
  );

  // The API refuses to restore it on its own while its Company is archived.
  if (company.archived) {
    return (
      <Dialog title="Restore this Follow-up">
        <p>{followUp.description}</p>
        <p>
          {company.name} is archived. Restore {company.name} first: the Follow-ups archived along
          with it come back with it.
        </p>
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Restore this Follow-up?">
      <p>{followUp.description}</p>
      <p>It comes back at {company.name}, in every list.</p>
      <NoteField value={note} onChange={setNote} />
      <RestoreFailure error={restore.error} />
      <div className="actions">
        <button type="button" disabled={restore.isPending} onClick={restore.mutate}>
          Restore
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Restores a Deal or a Contract with an optional Note, which brings it back at its Company and
 * makes it count for the Relationships again. While its Company is archived, it sends the User to
 * restore that first, as the API would refuse.
 */
function RestoreDialog({
  record,
  records,
  name,
  company,
  restore: restoreIt,
  onClose,
  onRestored,
}: {
  record: "Deal" | "Contract";
  records: string;
  name: string;
  company: { id: string; name: string; archived: boolean };
  restore: (note: string) => Promise<unknown>;
  onClose: () => void;
  onRestored: (restored: Restored) => void;
}): ReactElement {
  const [note, setNote] = useState("");
  const restore = useRestore(
    () => restoreIt(note),
    () => {
      onClose();
      onRestored({ name: `The ${record}`, listedAt: { id: company.id, name: company.name } });
    },
  );

  if (company.archived) {
    return (
      <Dialog title={`Restore this ${record}`}>
        <p>{name}</p>
        <p>
          {company.name} is archived. Restore {company.name} first: the {records} archived along
          with it come back with it.
        </p>
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={`Restore this ${record}?`}>
      <p>{name}</p>
      <p>It comes back at {company.name}, in every list, and counts for its Relationships again.</p>
      <NoteField value={note} onChange={setNote} />
      <RestoreFailure error={restore.error} />
      <div className="actions">
        <button type="button" disabled={restore.isPending} onClick={restore.mutate}>
          Restore
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

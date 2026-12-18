import {
  RELATIONSHIPS_HISTORY_FIELD,
  RELATIONSHIPS_SET_BY_HAND_HISTORY_FIELD,
  type HistoryEntry,
  type HistoryKind,
  type HistoryPage,
} from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { api } from "../api.ts";
import { causeContractName, contractFieldValue } from "../contracts.ts";
import { dealFieldValue } from "../deals.ts";
import { followUpFieldValue } from "../follow-ups.ts";
import { interactionFieldValue } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { relationshipLabel } from "../relationships.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";

/** Whose History it is. */
type RecordKind =
  "company" | "contact-person" | "interaction" | "follow-up" | "deal" | "contract" | "supply";

/**
 * How History names and shows each field of each kind of record, as the forms label them. Kept
 * per kind, so a field name two kinds share can't take the other's label or wording.
 */
const FIELDS: Record<
  RecordKind,
  {
    labels: Readonly<Record<string, string>>;
    /** `currency`: the one a Deal's or Contract's amounts are in. */
    value: (field: string, text: string, currency: string) => string | undefined;
  }
> = {
  company: {
    labels: {
      name: "Name",
      legalName: "Legal name",
      vatId: "VAT ID",
      website: "Website",
      street: "Street",
      postalCode: "Postal code",
      city: "City",
      countryCode: "Country",
      // Each Owner added or removed is a change of its own.
      owners: "Owner",
      // Each Relationship added or removed is a change of its own.
      [RELATIONSHIPS_HISTORY_FIELD]: "Relationship",
      // A value set by hand that a Deal or Contract now gives too: it follows from them since.
      [RELATIONSHIPS_SET_BY_HAND_HISTORY_FIELD]: "Relationship set by hand",
    },
    value: (field, text) =>
      field === RELATIONSHIPS_HISTORY_FIELD || field === RELATIONSHIPS_SET_BY_HAND_HISTORY_FIELD
        ? relationshipLabel(text)
        : undefined,
  },
  "contact-person": {
    labels: {
      companyId: "Company",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Phone",
      jobTitle: "Job title",
    },
    value: () => undefined,
  },
  interaction: {
    // Each Contact person or User added or removed is a change of its own.
    labels: {
      kind: "Kind",
      direction: "Direction",
      outcome: "Outcome",
      happenedAt: "When",
      summary: "Summary",
      contactPersons: "Contact person",
      users: "User",
      markedAnswered: "Marked answered",
    },
    value: interactionFieldValue,
  },
  "follow-up": {
    // Its Contact persons and Users are named as an Interaction's are.
    labels: {
      description: "What to do",
      dueDate: "Due date",
      contactPersons: "Contact person",
      users: "User",
      interactionId: "After Interaction",
      done: "Done",
    },
    value: followUpFieldValue,
  },
  deal: {
    // Each User and each line added, removed or changed is a change of its own.
    labels: {
      title: "Title",
      expectedCloseDate: "Expected close date",
      state: "State",
      stage: "Stage",
      discount: "Discount",
      users: "User",
      lines: "Product",
    },
    value: dealFieldValue,
  },
  contract: {
    // Each line added, removed or changed is a change of its own.
    labels: {
      kind: "Kind",
      term: "Term",
      startDate: "Start date",
      runsUntil: "Runs until",
      endDate: "End date",
      discount: "Discount",
      lines: "Product",
      about: "About",
      accomplishes: "Accomplishes",
      // A supplier Contract's lines, each with its price.
      supplies: "Supply",
    },
    value: contractFieldValue,
  },
  supply: {
    labels: {
      name: "Name",
      unit: "Unit",
      // Each name added or removed is a change of its own.
      otherNames: "Other name",
      // Another Supply merged into this one, by its name.
      merged: "Merged in",
    },
    value: () => undefined,
  },
};

const KIND_LABELS: Record<HistoryKind, string> = {
  created: "Created",
  edited: "Edited",
  moved: "Moved",
  archived: "Archived",
  restored: "Restored",
};

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });
const moment = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/**
 * The History of a Company, a Contact person, an Interaction, a Follow-up, a Deal, a Contract or a
 * Supply,
 * newest first, with older changes on request. A Deal's or Contract's comes with the currency its
 * amounts are in.
 */
export function HistoryList(
  props:
    | { companyId: string }
    | { contactPersonId: string }
    | { interactionId: string }
    | { followUpId: string }
    | { dealId: string; currency: string }
    | { contractId: string; currency: string }
    | { supplyId: string },
): ReactElement {
  const [of, id]: [RecordKind, string] =
    "companyId" in props
      ? ["company", props.companyId]
      : "contactPersonId" in props
        ? ["contact-person", props.contactPersonId]
        : "interactionId" in props
          ? ["interaction", props.interactionId]
          : "followUpId" in props
            ? ["follow-up", props.followUpId]
            : "dealId" in props
              ? ["deal", props.dealId]
              : "contractId" in props
                ? ["contract", props.contractId]
                : ["supply", props.supplyId];
  const currency = "currency" in props ? props.currency : "";
  const history = useInfiniteQuery({
    queryKey: ["history", of, id],
    queryFn: ({ pageParam, signal }) => {
      const params = { limit: PAGE_SIZE, offset: pageParam };
      switch (of) {
        case "company":
          return api.companyHistory(id, params, signal);
        case "contact-person":
          return api.contactPersonHistory(id, params, signal);
        case "interaction":
          return api.interactionHistory(id, params, signal);
        case "follow-up":
          return api.followUpHistory(id, params, signal);
        case "deal":
          return api.dealHistory(id, params, signal);
        case "contract":
          return api.contractHistory(id, params, signal);
        case "supply":
          return api.supplyHistory(id, params, signal);
      }
    },
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  if (history.isPending) return <p>Loading…</p>;
  if (history.isError) return <ErrorMessage message="Could not load History." />;
  const { pages } = history.data;
  const companyNames = Object.fromEntries(
    pages.flatMap((page) => Object.entries(page.companyNames)),
  );
  const causes: HistoryPage["causes"] = {
    deals: Object.fromEntries(pages.flatMap((page) => Object.entries(page.causes.deals))),
    contracts: Object.fromEntries(pages.flatMap((page) => Object.entries(page.causes.contracts))),
  };
  const startsAt = pages[0]?.startsAt;
  return (
    <>
      <ol className="history">
        {pages
          .flatMap((page) => page.items)
          .map((entry) => (
            <HistoryItem
              key={entry.id}
              of={of}
              recordId={id}
              entry={entry}
              companyNames={companyNames}
              causes={causes}
              currency={currency}
            />
          ))}
      </ol>
      {history.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={history.isFetchingNextPage}
          onClick={() => {
            void history.fetchNextPage();
          }}
        >
          Show older changes
        </button>
      ) : null}
      {startsAt === undefined ? null : (
        <p className="muted">History starts on {day.format(new Date(startsAt))}.</p>
      )}
    </>
  );
}

function HistoryItem({
  of,
  recordId,
  entry,
  companyNames,
  causes,
  currency,
}: {
  of: RecordKind;
  /** Whose History it is: the Company's id, on a Company's. */
  recordId: string;
  entry: HistoryEntry;
  companyNames: Readonly<Record<string, string>>;
  causes: HistoryPage["causes"];
  currency: string;
}): ReactElement {
  const companyName = (id: string | null): string =>
    id === null ? "–" : (companyNames[id] ?? "an unknown Company");
  const value = (field: string, text: string | null): string => {
    // A Contact person's move, or a restore into another Company.
    if (field === "companyId") return companyName(text);
    if (text === null) return "–";
    return FIELDS[of].value(field, text, currency) ?? text;
  };

  // A restore into another Company is one entry: "Restored, into Initech (was Globex)".
  const move =
    entry.kind === "restored"
      ? entry.changes.find((change) => change.field === "companyId")
      : undefined;
  const into =
    move === undefined ? "" : `, into ${companyName(move.new)} (was ${companyName(move.old)})`;
  const along =
    entry.alongWithCompany === null
      ? ""
      : ` along with ${companyName(entry.alongWithCompany.companyId)}`;
  // No User: the CRM itself made the change, because time passed or a Deal or Contract confirmed a
  // Relationship set by hand.
  const author =
    entry.author === null
      ? "CRM"
      : entry.author.deactivated
        ? `${entry.author.displayName} (no longer has access)`
        : entry.author.displayName;

  return (
    <li className="card">
      <h3>
        {KIND_LABELS[entry.kind]}
        {into}
        {along} by {author}
      </h3>
      <p className="muted">
        <time dateTime={entry.at}>{moment.format(new Date(entry.at))}</time>
      </p>
      {of === "company" && entry.cause !== null ? (
        <Cause companyId={recordId} cause={entry.cause} causes={causes} />
      ) : null}
      {/* The Admin's note on an archive or restore: plain text, which React escapes. */}
      {entry.note === null ? null : <blockquote className="note">{entry.note}</blockquote>}
      {entry.changes.length === 0 ? null : (
        <table>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">Before</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {entry.changes.map((change, index) => (
              // A field can change more than once in an entry: each person added or removed.
              <tr key={index}>
                <th scope="row">{FIELDS[of].labels[change.field] ?? change.field}</th>
                <td>{value(change.field, change.old)}</td>
                <td>{value(change.field, change.new)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {entry.contactPersons.length === 0 ? null : (
        <p>
          Along with it:{" "}
          {entry.contactPersons.map((cp) => `${cp.firstName} ${cp.lastName}`).join(", ")}
        </p>
      )}
    </li>
  );
}

/**
 * The Deal or Contract whose change changed a Company's Relationships, linking to it on the
 * Company's page. One archived since isn't on the Company page, so it is named without a link.
 */
function Cause({
  companyId,
  cause,
  causes,
}: {
  companyId: string;
  cause: NonNullable<HistoryEntry["cause"]>;
  causes: HistoryPage["causes"];
}): ReactElement {
  if (cause.kind === "deal") {
    const deal = causes.deals[cause.id];
    const name = deal === undefined ? "a Deal" : `Deal ${deal.title}`;
    return (
      <p>
        Because of{" "}
        {deal?.archived === true ? (
          `${name} (archived since)`
        ) : (
          <Link to="/companies/$companyId" params={{ companyId }} search={{ deal: cause.id }}>
            {name}
          </Link>
        )}
      </p>
    );
  }
  const contract = causes.contracts[cause.id];
  const name = contract === undefined ? "a Contract" : causeContractName(contract);
  return (
    <p>
      Because of{" "}
      {contract?.archived === true ? (
        `${name} (archived since)`
      ) : (
        <Link to="/companies/$companyId" params={{ companyId }} search={{ contract: cause.id }}>
          {name}
        </Link>
      )}
    </p>
  );
}

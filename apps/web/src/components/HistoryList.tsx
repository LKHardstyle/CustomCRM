import {
  RELATIONSHIPS_HISTORY_FIELD,
  type HistoryEntry,
  type HistoryKind,
} from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { api } from "../api.ts";
import { followUpFieldValue } from "../follow-ups.ts";
import { interactionFieldValue } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { relationshipLabel } from "../relationships.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";

/** How History names each field, as the forms label them. */
const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  legalName: "Legal name",
  vatId: "VAT ID",
  website: "Website",
  street: "Street",
  postalCode: "Postal code",
  city: "City",
  countryCode: "Country",
  // A Company's; each Owner added or removed is a change of its own.
  owners: "Owner",
  // A Company's; each Relationship added or removed is a change of its own.
  [RELATIONSHIPS_HISTORY_FIELD]: "Relationship",
  companyId: "Company",
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone",
  jobTitle: "Job title",
  // An Interaction's; each Contact person or User added or removed is a change of its own.
  kind: "Kind",
  direction: "Direction",
  outcome: "Outcome",
  happenedAt: "When",
  summary: "Summary",
  contactPersons: "Contact person",
  users: "User",
  markedAnswered: "Marked answered",
  // A Follow-up's; its Contact persons and Users are named as an Interaction's are.
  description: "What to do",
  dueDate: "Due date",
  interactionId: "After Interaction",
  done: "Done",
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
 * The History of a Company, a Contact person, an Interaction or a Follow-up, newest first, with
 * older changes on request.
 */
export function HistoryList(
  props:
    | { companyId: string }
    | { contactPersonId: string }
    | { interactionId: string }
    | { followUpId: string },
): ReactElement {
  const history = useInfiniteQuery({
    queryKey:
      "companyId" in props
        ? ["history", "company", props.companyId]
        : "contactPersonId" in props
          ? ["history", "contact-person", props.contactPersonId]
          : "interactionId" in props
            ? ["history", "interaction", props.interactionId]
            : ["history", "follow-up", props.followUpId],
    queryFn: ({ pageParam, signal }) => {
      const params = { limit: PAGE_SIZE, offset: pageParam };
      if ("companyId" in props) return api.companyHistory(props.companyId, params, signal);
      if ("contactPersonId" in props) {
        return api.contactPersonHistory(props.contactPersonId, params, signal);
      }
      if ("interactionId" in props) {
        return api.interactionHistory(props.interactionId, params, signal);
      }
      return api.followUpHistory(props.followUpId, params, signal);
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
  const startsAt = pages[0]?.startsAt;
  return (
    <>
      <ol className="history">
        {pages
          .flatMap((page) => page.items)
          .map((entry) => (
            <HistoryItem key={entry.id} entry={entry} companyNames={companyNames} />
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
  entry,
  companyNames,
}: {
  entry: HistoryEntry;
  companyNames: Readonly<Record<string, string>>;
}): ReactElement {
  const companyName = (id: string | null): string =>
    id === null ? "–" : (companyNames[id] ?? "an unknown Company");
  const value = (field: string, text: string | null): string => {
    if (field === "companyId") return companyName(text);
    if (text === null) return "–";
    if (field === RELATIONSHIPS_HISTORY_FIELD) return relationshipLabel(text) ?? text;
    return interactionFieldValue(field, text) ?? followUpFieldValue(field, text) ?? text;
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
  const author = entry.author.deactivated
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
                <th scope="row">{FIELD_LABELS[change.field] ?? change.field}</th>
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

import type { HistoryEntry, HistoryKind } from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { api } from "../api.ts";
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
  companyId: "Company",
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone",
  jobTitle: "Job title",
};

const KIND_LABELS: Record<HistoryKind, string> = {
  created: "Created",
  edited: "Edited",
  moved: "Moved",
  archived: "Archived",
  restored: "Restored",
};

/** Entries loaded at a time; the API allows up to 100. */
const PAGE_SIZE = 50;

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });
const moment = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** The History of a Company or a Contact person, newest first, with older changes on request. */
export function HistoryList(
  props: { companyId: string } | { contactPersonId: string },
): ReactElement {
  const history = useInfiniteQuery({
    queryKey:
      "companyId" in props
        ? ["history", "company", props.companyId]
        : ["history", "contact-person", props.contactPersonId],
    queryFn: ({ pageParam, signal }) => {
      const params = { limit: PAGE_SIZE, offset: pageParam };
      return "companyId" in props
        ? api.companyHistory(props.companyId, params, signal)
        : api.contactPersonHistory(props.contactPersonId, params, signal);
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total && last.items.length > 0 ? loaded : undefined;
    },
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
  const value = (field: string, text: string | null): string =>
    field === "companyId" ? companyName(text) : (text ?? "–");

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
            {entry.changes.map((change) => (
              <tr key={change.field}>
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

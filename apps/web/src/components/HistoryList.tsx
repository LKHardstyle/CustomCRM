import type { HistoryEntry, HistoryKind, HistoryPage } from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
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
};

const HISTORY_LIMIT = 100;

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });
const moment = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** The History of a Company or a Contact person, newest first. */
export function HistoryList(
  props: { companyId: string } | { contactPersonId: string },
): ReactElement {
  const history = useQuery({
    queryKey:
      "companyId" in props
        ? ["history", "company", props.companyId]
        : ["history", "contact-person", props.contactPersonId],
    queryFn: ({ signal }) =>
      "companyId" in props
        ? api.companyHistory(props.companyId, { limit: HISTORY_LIMIT }, signal)
        : api.contactPersonHistory(props.contactPersonId, { limit: HISTORY_LIMIT }, signal),
  });

  if (history.isPending) return <p>Loading…</p>;
  if (history.isError) return <ErrorMessage message="Could not load History." />;
  const page = history.data;
  return (
    <>
      <ol className="history">
        {page.items.map((entry) => (
          <HistoryItem key={entry.id} entry={entry} page={page} />
        ))}
      </ol>
      {page.total > page.items.length ? (
        <p>Showing the latest {page.items.length} changes.</p>
      ) : null}
      <p className="muted">History starts on {day.format(new Date(page.startsAt))}.</p>
    </>
  );
}

function HistoryItem({ entry, page }: { entry: HistoryEntry; page: HistoryPage }): ReactElement {
  const companyName = (id: string | null): string =>
    id === null ? "–" : (page.companyNames[id] ?? "an unknown Company");
  const value = (field: string, text: string | null): string =>
    field === "companyId" ? companyName(text) : (text ?? "–");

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
        {along} by {author}
      </h3>
      <p className="muted">
        <time dateTime={entry.at}>{moment.format(new Date(entry.at))}</time>
      </p>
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

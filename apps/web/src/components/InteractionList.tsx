import type { Interaction } from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { interactionHeading, summaryParts } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { InteractionDialog, type ContactPersonName } from "./InteractionDialog.tsx";

/**
 * The Interactions of a Company, of a Contact person at whichever Company each took place, or
 * that a User took part in, newest first. On a Company's or Contact person's page there is a
 * button to log one: from a Contact person's page, the new Interaction is with their Company and
 * they are ticked. Each Interaction shows its History on request, and offers to edit it to the
 * Users who took part.
 */
export function InteractionList(
  props:
    | { of: "company"; company: { id: string; name: string | undefined } }
    | {
        of: "contact-person";
        company: { id: string; name: string | undefined };
        contactPerson: ContactPersonName;
      }
    | { of: "user"; userId: string },
): ReactElement {
  const [logging, setLogging] = useState(false);
  const interactions = useInfiniteQuery({
    queryKey:
      props.of === "company"
        ? ["interactions", "company", props.company.id]
        : props.of === "contact-person"
          ? ["interactions", "contact-person", props.contactPerson.id]
          : ["interactions", "user", props.userId],
    queryFn: ({ pageParam, signal }) => {
      const params = { limit: PAGE_SIZE, offset: pageParam };
      if (props.of === "company") return api.companyInteractions(props.company.id, params, signal);
      if (props.of === "contact-person") {
        return api.contactPersonInteractions(props.contactPerson.id, params, signal);
      }
      return api.userInteractions(props.userId, params, signal);
    },
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <section>
      <header className="page-header">
        <h2>Interactions</h2>
        {props.of === "user" ? null : (
          <button
            type="button"
            onClick={() => {
              setLogging(true);
            }}
          >
            Log Interaction
          </button>
        )}
      </header>
      {logging && props.of !== "user" ? (
        <InteractionDialog
          company={props.company}
          contactPersons={props.of === "contact-person" ? [props.contactPerson] : []}
          onClose={() => {
            setLogging(false);
          }}
        />
      ) : null}
      {interactions.isPending ? <p>Loading…</p> : null}
      <ErrorMessage message={interactions.isError ? "Could not load Interactions." : undefined} />
      {interactions.data === undefined ? null : (
        <>
          {interactions.data.pages[0]?.total === 0 ? (
            <p className="muted">No Interactions yet.</p>
          ) : (
            <ol className="interactions">
              {interactions.data.pages
                .flatMap((page) => page.items)
                .map((interaction) => (
                  <InteractionItem key={interaction.id} interaction={interaction} />
                ))}
            </ol>
          )}
          {interactions.hasNextPage ? (
            <button
              type="button"
              className="secondary"
              disabled={interactions.isFetchingNextPage}
              onClick={() => {
                void interactions.fetchNextPage();
              }}
            >
              Show older Interactions
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function InteractionItem({ interaction }: { interaction: Interaction }): ReactElement {
  const me = useSignedInUser();
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const historyId = useId();
  const heading = interactionHeading(interaction);
  // The API lets only those who took part edit it.
  const tookPart = interaction.users.some((user) => user.id === me.id);
  return (
    <li className="card">
      <h3>
        {heading.lead} · <time dateTime={interaction.happenedAt}>{heading.moment}</time>
        {heading.tail}
      </h3>
      {interaction.summary === null ? null : <Summary summary={interaction.summary} />}
      <div className="actions">
        {tookPart ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEditing(true);
            }}
          >
            Edit
          </button>
        ) : null}
        <button
          type="button"
          className="secondary"
          aria-expanded={showHistory}
          aria-controls={historyId}
          onClick={() => {
            setShowHistory((shown) => !shown);
          }}
        >
          History
        </button>
      </div>
      {showHistory ? (
        <div id={historyId}>
          <HistoryList interactionId={interaction.id} />
        </div>
      ) : null}
      {editing ? (
        <InteractionDialog
          company={interaction.company}
          editing={interaction}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </li>
  );
}

/** Plain text, which React escapes, with its http(s) links made clickable. */
function Summary({ summary }: { summary: string }): ReactElement {
  return (
    <p className="summary">
      {summaryParts(summary).map((part, index) =>
        "link" in part ? (
          <a key={index} href={part.link} target="_blank" rel="noopener noreferrer">
            {part.link}
          </a>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </p>
  );
}

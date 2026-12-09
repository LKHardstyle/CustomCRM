import type { Interaction } from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { interactionHeading, summaryParts } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { LogInteractionDialog, type ContactPersonName } from "./LogInteractionDialog.tsx";

/**
 * The Interactions of a Company, or of a Contact person at whichever Company each took place,
 * newest first, with a button to log one. From a Contact person's page, the new Interaction is
 * with their Company and they are ticked.
 */
export function InteractionList(
  props: { company: { id: string; name: string | undefined } } & (
    { of: "company" } | { of: "contact-person"; contactPerson: ContactPersonName }
  ),
): ReactElement {
  const [logging, setLogging] = useState(false);
  const interactions = useInfiniteQuery({
    queryKey:
      props.of === "company"
        ? ["interactions", "company", props.company.id]
        : ["interactions", "contact-person", props.contactPerson.id],
    queryFn: ({ pageParam, signal }) => {
      const params = { limit: PAGE_SIZE, offset: pageParam };
      return props.of === "company"
        ? api.companyInteractions(props.company.id, params, signal)
        : api.contactPersonInteractions(props.contactPerson.id, params, signal);
    },
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <section>
      <header className="page-header">
        <h2>Interactions</h2>
        <button
          type="button"
          onClick={() => {
            setLogging(true);
          }}
        >
          Log Interaction
        </button>
      </header>
      {logging ? (
        <LogInteractionDialog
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
  const heading = interactionHeading(interaction);
  return (
    <li className="card">
      <h3>
        {heading.lead} · <time dateTime={interaction.happenedAt}>{heading.moment}</time>
        {heading.tail}
      </h3>
      {interaction.summary === null ? null : <Summary summary={interaction.summary} />}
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

import type { Interaction } from "@customcrm/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { toFailure } from "../forms.ts";
import { interactionHeading, summaryParts } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { useCanArchive, useSignedInUser } from "../signedInUser.ts";
import { ArchiveDialog } from "./ArchiveDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { InteractionDialog, type ContactPersonName } from "./InteractionDialog.tsx";
import { noteBody } from "./NoteField.tsx";

/**
 * The Interactions of a Company, of a Contact person at whichever Company each took place, or
 * that a User took part in, newest first; or the Unanswered ones a User took part in, oldest
 * first. On a Company's or Contact person's page there is a button to log one: from a Contact
 * person's page, the new Interaction is with their Company and they are ticked. Each Interaction
 * shows its History on request, and offers to edit it, or mark it answered, to the Users who took
 * part, and to archive it to an Admin.
 */
export function InteractionList(
  props:
    | { of: "company"; company: { id: string; name: string | undefined } }
    | {
        of: "contact-person";
        company: { id: string; name: string | undefined };
        contactPerson: ContactPersonName;
      }
    | { of: "user"; userId: string }
    | { of: "unanswered"; userId: string },
): ReactElement {
  const [logging, setLogging] = useState(false);
  const interactions = useInfiniteQuery({
    queryKey:
      props.of === "company"
        ? ["interactions", "company", props.company.id]
        : props.of === "contact-person"
          ? ["interactions", "contact-person", props.contactPerson.id]
          : ["interactions", props.of, props.userId],
    queryFn: ({ pageParam, signal }) => {
      const params = { limit: PAGE_SIZE, offset: pageParam };
      switch (props.of) {
        case "company":
          return api.companyInteractions(props.company.id, params, signal);
        case "contact-person":
          return api.contactPersonInteractions(props.contactPerson.id, params, signal);
        case "user":
          return api.userInteractions(props.userId, params, signal);
        case "unanswered":
          return api.unansweredInteractions({ ...params, userId: props.userId }, signal);
      }
    },
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });
  const ofCompany = props.of === "company" || props.of === "contact-person";

  return (
    <section>
      <header className="page-header">
        <h2>Interactions</h2>
        {ofCompany ? (
          <button
            type="button"
            onClick={() => {
              setLogging(true);
            }}
          >
            Log Interaction
          </button>
        ) : null}
      </header>
      {logging && ofCompany ? (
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
            <p className="muted">
              {props.of === "unanswered" ? "Nothing is Unanswered." : "No Interactions yet."}
            </p>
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
              {props.of === "unanswered" ? "Show more" : "Show older Interactions"}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function InteractionItem({ interaction }: { interaction: Interaction }): ReactElement {
  const me = useSignedInUser();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const historyId = useId();
  const heading = interactionHeading(interaction);
  // The API lets only those who took part edit it, or mark it answered.
  const tookPart = interaction.users.some((user) => user.id === me.id);
  const markAnswered = useMutation({
    mutationFn: (markedAnswered: boolean) =>
      api.updateInteraction(interaction.id, { markedAnswered, version: interaction.version }),
    // Marking one answered can change whether it is listed, and adds to its History.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["interactions"] }),
        queryClient.invalidateQueries({ queryKey: ["history", "interaction"] }),
      ]),
  });
  const canArchive = useCanArchive();
  const archive = useMutation({
    mutationFn: (note: string) =>
      api.archiveInteraction(interaction.id, { version: interaction.version, ...noteBody(note) }),
    // It leaves every list, and can make others Unanswered again.
    onSuccess: async () => {
      setArchiving(false);
      await Promise.all(
        ["interactions", "archived"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: async (err) => {
      // Someone else changed or archived it meanwhile: show the lists as they are now.
      if (isApiProblem(err, "stale-version") || isApiProblem(err, "not-found")) {
        await queryClient.invalidateQueries({ queryKey: ["interactions"] });
      }
    },
  });
  return (
    <li className="card">
      <h3>
        {heading.lead} · <time dateTime={interaction.happenedAt}>{heading.moment}</time>
        {heading.tail}
      </h3>
      {interaction.unanswered ? <span className="badge">Unanswered</span> : null}
      {interaction.markedAnswered ? <span className="muted">Marked answered</span> : null}
      {interaction.summary === null ? null : <Summary summary={interaction.summary} />}
      <div className="actions">
        {tookPart && interaction.unanswered ? (
          <button
            type="button"
            className="secondary"
            disabled={markAnswered.isPending}
            onClick={() => {
              markAnswered.mutate(true);
            }}
          >
            Mark answered
          </button>
        ) : null}
        {tookPart && interaction.markedAnswered ? (
          <button
            type="button"
            className="secondary"
            disabled={markAnswered.isPending}
            onClick={() => {
              markAnswered.mutate(false);
            }}
          >
            Undo
          </button>
        ) : null}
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
      <ErrorMessage
        message={markAnswered.isError ? toFailure(markAnswered.error).message : undefined}
      />
      {showHistory ? (
        <div id={historyId}>
          <HistoryList interactionId={interaction.id} />
        </div>
      ) : null}
      {archiving ? (
        <ArchiveDialog
          title="Archive this Interaction?"
          archive={archive}
          onClose={() => {
            setArchiving(false);
          }}
        >
          <p>
            {heading.lead} · {heading.moment}
            {heading.tail}
          </p>
          <p>It disappears from every list. An Admin can restore it from the Archived view.</p>
        </ArchiveDialog>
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

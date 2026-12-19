import type { Interaction, InteractionPage } from "@customcrm/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { toFailure } from "../forms.ts";
import { interactionHeading, summaryParts } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { useMayArchiveAt, useSignedInUser } from "../signedInUser.ts";
import { ArchiveDialog } from "./ArchiveDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { FollowUpDialog } from "./FollowUpDialog.tsx";
import { InteractionFollowUps, MarkDoneOffer } from "./FollowUpList.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { InteractionDialog, type ContactPersonName } from "./InteractionDialog.tsx";
import { noteBody } from "./NoteField.tsx";

/**
 * The Interactions of a Company, of a Contact person at whichever Company each took place, or
 * that a User took part in, newest first; or the Unanswered ones a User took part in, oldest
 * first. On a Company's or Contact person's page there is a button to log one: from a Contact
 * person's page, the new Interaction is with their Company and they are ticked. Each Interaction
 * shows its History on request, and offers to edit it, or mark it answered, to the Users who took
 * part, and to archive it to an Admin or an Owner of its Company. Under each are the Follow-ups
 * planned after it, and anyone may plan one from it. After logging one, the User is offered
 * Mark done on their Follow-ups at that Company. On a Company's page, `shown` is the Interaction a
 * link pointed to: older pages are loaded until it is listed, and it is scrolled to and marked.
 */
export function InteractionList(props: ListOf): ReactElement {
  const [logging, setLogging] = useState(false);
  const [offering, setOffering] = useState(false);
  const source = sourceOf(props);
  const { empty, more } = WORDING[props.of];
  const interactions = useInfiniteQuery({
    queryKey: ["interactions", ...source.key],
    queryFn: ({ pageParam, signal }) =>
      source.load({ limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });
  const ofCompany = props.of === "company" || props.of === "contact-person";
  const shown = props.of === "company" ? props.shown : undefined;
  const items = interactions.data?.pages.flatMap((page) => page.items) ?? [];
  const listed = shown !== undefined && items.some((interaction) => interaction.id === shown);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = interactions;
  useEffect(() => {
    if (shown !== undefined && !listed && hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [shown, listed, hasNextPage, isFetchingNextPage, fetchNextPage]);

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
          onLogged={() => {
            setOffering(true);
          }}
        />
      ) : null}
      {offering && ofCompany ? (
        <MarkDoneOffer
          company={props.company}
          onDismiss={() => {
            setOffering(false);
          }}
        />
      ) : null}
      {interactions.isPending ? <p>Loading…</p> : null}
      <ErrorMessage message={interactions.isError ? "Could not load Interactions." : undefined} />
      {interactions.data === undefined ? null : (
        <>
          {interactions.data.pages[0]?.total === 0 ? (
            <p className="muted">{empty}</p>
          ) : (
            <ol className="interactions">
              {items.map((interaction) => (
                <InteractionItem
                  key={interaction.id}
                  interaction={interaction}
                  shown={interaction.id === shown}
                />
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
              {more}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Which Interactions a list shows. */
type ListOf =
  | {
      of: "company";
      company: { id: string; name: string | undefined };
      /** The Interaction a link pointed to. */
      shown?: string | undefined;
    }
  | {
      of: "contact-person";
      company: { id: string; name: string | undefined };
      contactPerson: ContactPersonName;
    }
  | { of: "user"; userId: string }
  | { of: "unanswered"; userId: string };

/** What each kind of list says when it is empty, and on the button that loads more. */
const WORDING: Record<ListOf["of"], { empty: string; more: string }> = {
  company: { empty: "No Interactions yet.", more: "Show older Interactions" },
  "contact-person": { empty: "No Interactions yet.", more: "Show older Interactions" },
  user: { empty: "No Interactions yet.", more: "Show older Interactions" },
  unanswered: { empty: "Nothing is Unanswered.", more: "Show more" },
};

/** Where a list's pages come from, and the cache key they are kept under (after "interactions"). */
function sourceOf(list: ListOf): {
  key: readonly string[];
  load: (page: { limit: number; offset: number }, signal: AbortSignal) => Promise<InteractionPage>;
} {
  switch (list.of) {
    case "company":
      return {
        key: ["company", list.company.id],
        load: (page, signal) => api.companyInteractions(list.company.id, page, signal),
      };
    case "contact-person":
      return {
        key: ["contact-person", list.contactPerson.id],
        load: (page, signal) => api.contactPersonInteractions(list.contactPerson.id, page, signal),
      };
    case "user":
      return {
        key: ["user", list.userId],
        load: (page, signal) => api.userInteractions(list.userId, page, signal),
      };
    case "unanswered":
      return {
        key: ["unanswered", list.userId],
        load: (page, signal) =>
          api.unansweredInteractions({ ...page, userId: list.userId }, signal),
      };
  }
}

function InteractionItem({
  interaction,
  shown = false,
}: {
  interaction: Interaction;
  /** Whether a link pointed to it: it is scrolled to and marked. */
  shown?: boolean;
}): ReactElement {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (shown) item.current?.scrollIntoView({ block: "center" });
  }, [shown]);
  const me = useSignedInUser();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [planning, setPlanning] = useState(false);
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
  const canArchive = useMayArchiveAt(interaction.company.id);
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
    <li ref={item} className="card" aria-current={shown ? "true" : undefined}>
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
          onClick={() => {
            setPlanning(true);
          }}
        >
          Plan follow-up
        </button>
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
      <InteractionFollowUps interactionId={interaction.id} />
      {planning ? (
        <FollowUpDialog
          company={interaction.company}
          from={{ interaction }}
          onClose={() => {
            setPlanning(false);
          }}
        />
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
          <p>
            It disappears from every list. An Admin or an Owner of its Company can restore it from
            the Archived view.
          </p>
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

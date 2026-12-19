import type { FollowUp, FollowUpPage } from "@customcrm/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { formatDueDate, isOverdue, localDate } from "../follow-ups.ts";
import { failureMessage } from "../forms.ts";
import { summaryParts } from "../interactions.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { useMayArchiveAt, useSignedInUser } from "../signedInUser.ts";
import { ArchiveDialog } from "./ArchiveDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { FollowUpDialog } from "./FollowUpDialog.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { noteBody } from "./NoteField.tsx";
import type { ContactPersonName } from "./InteractionDialog.tsx";

/** Which Follow-ups a list shows. */
type ListOf =
  | { of: "company"; company: { id: string; name: string | undefined } }
  | {
      of: "contact-person";
      company: { id: string; name: string | undefined };
      contactPerson: ContactPersonName;
    }
  | { of: "user"; userId: string };

/** Where a list's pages come from, and the cache key they are kept under (after "follow-ups"). */
function sourceOf(
  list: ListOf,
  includeDone: boolean,
): {
  key: readonly unknown[];
  load: (page: { limit: number; offset: number }, signal: AbortSignal) => Promise<FollowUpPage>;
} {
  const query = (page: { limit: number; offset: number }) => ({ ...page, includeDone });
  switch (list.of) {
    case "company":
      return {
        key: ["company", list.company.id, { includeDone }],
        load: (page, signal) => api.companyFollowUps(list.company.id, query(page), signal),
      };
    case "contact-person":
      return {
        key: ["contact-person", list.contactPerson.id, { includeDone }],
        load: (page, signal) =>
          api.contactPersonFollowUps(list.contactPerson.id, query(page), signal),
      };
    case "user":
      return {
        key: ["user", list.userId, { includeDone }],
        load: (page, signal) => api.userFollowUps(list.userId, query(page), signal),
      };
  }
}

/**
 * The Follow-ups of a Company, of a Contact person, or for a User, oldest due first: those not
 * Done, or with the toggle all of them. Overdue ones are highlighted by the browser's date. On a
 * Company's or Contact person's page there is a button to plan one.
 *
 * `shown` is a Follow-up a link pointed to: the list includes Done ones, loads pages until it is
 * there, then scrolls to it and marks it.
 */
export function FollowUpList(props: ListOf & { shown?: string | undefined }): ReactElement {
  const { shown } = props;
  const [includeDone, setIncludeDone] = useState(shown !== undefined);
  const [planning, setPlanning] = useState(false);
  const toggleId = useId();
  const source = sourceOf(props, includeDone);
  const followUps = useInfiniteQuery({
    queryKey: ["follow-ups", ...source.key],
    queryFn: ({ pageParam, signal }) =>
      source.load({ limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });
  const ofCompany = props.of === "company" || props.of === "contact-person";
  const loaded = followUps.data?.pages.flatMap((page) => page.items) ?? [];
  const shownLoaded = loaded.some((followUp) => followUp.id === shown);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = followUps;

  useEffect(() => {
    if (shown === undefined || shownLoaded || !hasNextPage || isFetchingNextPage) return;
    void fetchNextPage();
  }, [shown, shownLoaded, hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <section>
      <header className="page-header">
        <h2>Follow-ups</h2>
        <label className="checkbox" htmlFor={toggleId}>
          <input
            id={toggleId}
            type="checkbox"
            checked={includeDone}
            onChange={(event) => {
              setIncludeDone(event.target.checked);
            }}
          />{" "}
          Show Done ones
        </label>
        {ofCompany ? (
          <button
            type="button"
            onClick={() => {
              setPlanning(true);
            }}
          >
            Plan follow-up
          </button>
        ) : null}
      </header>
      {planning && ofCompany ? (
        <FollowUpDialog
          company={props.company}
          from={{ contactPersons: props.of === "contact-person" ? [props.contactPerson] : [] }}
          onClose={() => {
            setPlanning(false);
          }}
        />
      ) : null}
      {followUps.isPending ? <p>Loading…</p> : null}
      <ErrorMessage message={followUps.isError ? "Could not load Follow-ups." : undefined} />
      {followUps.data === undefined ? null : (
        <>
          {followUps.data.pages[0]?.total === 0 ? (
            <p className="muted">{includeDone ? "No Follow-ups yet." : "No Follow-ups to do."}</p>
          ) : (
            <ol className="follow-ups">
              {loaded.map((followUp) => (
                <FollowUpItem key={followUp.id} followUp={followUp} shown={followUp.id === shown} />
              ))}
            </ol>
          )}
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
      )}
    </section>
  );
}

/**
 * Whether the signed-in User may edit this Follow-up and mark it Done (the rule the API enforces,
 * ADR 0006 as amended): one of its Users, an Owner of its Company, or an Admin.
 */
function useMayChange(followUp: FollowUp): boolean {
  const me = useSignedInUser();
  const ownerOrAdmin = useMayArchiveAt(followUp.company.id);
  return ownerOrAdmin || followUp.users.some((user) => user.id === me.id);
}

/**
 * Marks a Follow-up Done, or undoes that, with the version it was loaded at. `onMarked` gets it
 * as it is now.
 */
function useMarkDone(followUp: FollowUp, onMarked: (marked: FollowUp) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (done: boolean) =>
      api.updateFollowUp(followUp.id, { done, version: followUp.version }),
    // It can leave or join lists, changes the count, and adds to its History.
    onSuccess: (marked) => {
      onMarked(marked);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["follow-ups"] }),
        queryClient.invalidateQueries({ queryKey: ["history", "follow-up"] }),
      ]);
    },
    onError: async (err) => {
      // Someone else changed it meanwhile: show it as it is now.
      if (isApiProblem(err, "stale-version") || isApiProblem(err, "not-found")) {
        await queryClient.invalidateQueries({ queryKey: ["follow-ups"] });
      }
    },
  });
}

/** Who and what a Follow-up is about: its Users, then its Contact persons with their Company. */
export function followUpPeople(followUp: FollowUp): string {
  const users = followUp.users
    .map((user) =>
      user.deactivated ? `${user.displayName} (no longer has access)` : user.displayName,
    )
    .join(", ");
  const contactPersons = followUp.contactPersons
    .map(
      (cp) =>
        `${cp.firstName} ${cp.lastName}${
          cp.archived ? " (archived)" : cp.movedAway ? " (moved away)" : ""
        }`,
    )
    .join(", ");
  const them =
    contactPersons === "" ? followUp.company.name : `${contactPersons} (${followUp.company.name})`;
  return `${users} → ${them}`;
}

/** Archives a Follow-up on its own, with the version it was loaded at and an optional Note. */
function useArchive(followUp: FollowUp, onArchived: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (note: string) =>
      api.archiveFollowUp(followUp.id, { version: followUp.version, ...noteBody(note) }),
    // It leaves every list and the count, and joins the Archived view.
    onSuccess: async () => {
      onArchived();
      await Promise.all(
        ["follow-ups", "archived"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
    },
    onError: async (err) => {
      // Someone else changed or archived it meanwhile: show the lists as they are now.
      if (isApiProblem(err, "stale-version") || isApiProblem(err, "not-found")) {
        await queryClient.invalidateQueries({ queryKey: ["follow-ups"] });
      }
    },
  });
}

/**
 * One Follow-up: what to do, when it is due (highlighted if overdue), who it is for and with, and
 * whether it is Done. Those who may change it get Edit and Mark done (or Undo); everyone else
 * sees it read-only. Admins and its Company's Owners may archive it. Its History is shown on
 * request.
 */
export function FollowUpItem({
  followUp,
  onMarked = () => undefined,
  shown = false,
}: {
  followUp: FollowUp;
  /** Told of it as it is after being marked Done or undone here. */
  onMarked?: (marked: FollowUp) => void;
  /** A link pointed to it: it is scrolled into view and marked. */
  shown?: boolean;
}): ReactElement {
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (shown) item.current?.scrollIntoView({ block: "center" });
  }, [shown]);
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const historyId = useId();
  const mayChange = useMayChange(followUp);
  const mayArchive = useMayArchiveAt(followUp.company.id);
  const markDone = useMarkDone(followUp, onMarked);
  const archive = useArchive(followUp, () => {
    setArchiving(false);
  });
  const today = localDate(new Date());
  const overdue = isOverdue(followUp, today);

  return (
    <li
      ref={item}
      className={overdue ? "card overdue" : "card"}
      aria-current={shown ? "true" : undefined}
    >
      <h3>
        <Description description={followUp.description} />
      </h3>
      <p>
        Due <time dateTime={followUp.dueDate}>{formatDueDate(followUp.dueDate)}</time>
        {overdue ? <span className="badge">Overdue</span> : null}
        {" · "}
        {followUpPeople(followUp)}
      </p>
      {followUp.done === null ? null : (
        <p className="muted">
          Done by{" "}
          {followUp.done.by.deactivated
            ? `${followUp.done.by.displayName} (no longer has access)`
            : followUp.done.by.displayName}
        </p>
      )}
      <div className="actions">
        {mayChange ? (
          <button
            type="button"
            className="secondary"
            disabled={markDone.isPending}
            onClick={() => {
              markDone.mutate(followUp.done === null);
            }}
          >
            {followUp.done === null ? "Mark done" : "Undo"}
          </button>
        ) : null}
        {mayChange ? (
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
        {mayArchive ? (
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
      <ErrorMessage message={failureMessage(markDone.error)} />
      {showHistory ? (
        <div id={historyId}>
          <HistoryList followUpId={followUp.id} />
        </div>
      ) : null}
      {archiving ? (
        <ArchiveDialog
          title="Archive this Follow-up?"
          archive={archive}
          onClose={() => {
            setArchiving(false);
          }}
        >
          <p>{followUp.description}</p>
          <p>
            It disappears from every list. An Admin or an Owner of its Company can restore it from
            the Archived view.
          </p>
        </ArchiveDialog>
      ) : null}
      {editing ? (
        <FollowUpDialog
          company={followUp.company}
          editing={followUp}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </li>
  );
}

/** Plain text, which React escapes, with its http(s) links made clickable. */
function Description({ description }: { description: string }): ReactElement {
  return (
    <>
      {summaryParts(description).map((part, index) =>
        "link" in part ? (
          <a key={index} href={part.link} target="_blank" rel="noopener noreferrer">
            {part.link}
          </a>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

/**
 * Under an Interaction: the Follow-ups planned after it, Done ones included. Nothing is shown
 * while there are none.
 */
export function InteractionFollowUps({ interactionId }: { interactionId: string }): ReactElement {
  const followUps = useQuery({
    queryKey: ["follow-ups", "interaction", interactionId],
    queryFn: ({ signal }) =>
      api.interactionFollowUps(interactionId, { includeDone: true, limit: 100 }, signal),
  });
  if (followUps.isError) return <ErrorMessage message="Could not load its Follow-ups." />;
  const items = followUps.data?.items ?? [];
  if (items.length === 0) return <></>;
  return (
    <section aria-label="Follow-ups planned after it">
      <h4>Follow-ups</h4>
      <ol className="follow-ups">
        {items.map((followUp) => (
          <FollowUpItem key={followUp.id} followUp={followUp} />
        ))}
      </ol>
    </section>
  );
}

/** How many of a Company's Follow-ups that aren't Done the offer looks through; the API allows up to 100. */
const OFFERED_FROM = 100;

/**
 * After logging an Interaction: the signed-in User's Follow-ups at that Company that aren't Done,
 * each with Mark done. An offer only: logging never marks anything Done. Nothing is shown while
 * there are none.
 */
export function MarkDoneOffer({
  company,
  onDismiss,
}: {
  company: { id: string; name: string | undefined };
  onDismiss: () => void;
}): ReactElement {
  const me = useSignedInUser();
  // Those offered, as last seen: one marked Done here leaves the query's list but stays in view
  // with Undo rather than vanishing.
  const [offered, setOffered] = useState<readonly FollowUp[] | undefined>(undefined);
  const followUps = useQuery({
    // Its own key: the Company's list keeps pages under ["follow-ups", "company", ...].
    queryKey: ["follow-ups", "offer", company.id],
    queryFn: ({ signal }) =>
      api.companyFollowUps(company.id, { includeDone: false, limit: OFFERED_FROM }, signal),
  });
  const notDone = followUps.data?.items ?? [];
  if (offered === undefined && followUps.data !== undefined) {
    setOffered(notDone.filter((followUp) => followUp.users.some((user) => user.id === me.id)));
  }
  // The newer of the two: the list may still hold one from before it was marked here.
  const shown = (offered ?? []).map((seen) => {
    const listed = notDone.find((followUp) => followUp.id === seen.id);
    return listed !== undefined && listed.version >= seen.version ? listed : seen;
  });
  if (shown.length === 0) return <></>;
  return (
    <section className="card offer" aria-label={`Your Follow-ups at ${company.name ?? "…"}`}>
      <h3>Your Follow-ups at {company.name}</h3>
      <p className="muted">Is any of them done now?</p>
      <ol className="follow-ups">
        {shown.map((followUp) => (
          <FollowUpItem
            key={followUp.id}
            followUp={followUp}
            onMarked={(marked) => {
              setOffered((seen) => seen?.map((item) => (item.id === marked.id ? marked : item)));
            }}
          />
        ))}
      </ol>
      <button type="button" className="secondary" onClick={onDismiss}>
        Close
      </button>
    </section>
  );
}

import type { Deal } from "@customcrm/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { dealStanding } from "../deals.ts";
import { formatDueDate } from "../follow-ups.ts";
import { formatPrice } from "../money.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { useMayArchiveAt } from "../signedInUser.ts";
import { ArchiveDialog } from "./ArchiveDialog.tsx";
import { DealDialog } from "./DealDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { userName } from "./InteractionDialog.tsx";
import { LoseDealDialog } from "./LoseDealDialog.tsx";
import { noteBody } from "./NoteField.tsx";
import { WinDealDialog } from "./WinDealDialog.tsx";

/**
 * A Company's Deals, newest first, with a button to open one. `shown` is the Deal a link pointed
 * to, which is marked.
 */
export function DealList({
  company,
  shown,
}: {
  company: { id: string; name: string };
  shown?: string | undefined;
}): ReactElement {
  const [opening, setOpening] = useState(false);
  const deals = useInfiniteQuery({
    queryKey: ["deals", "company", company.id],
    queryFn: ({ pageParam, signal }) =>
      api.companyDeals(company.id, { limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <section>
      <header className="page-header">
        <h2>Deals</h2>
        <button
          type="button"
          onClick={() => {
            setOpening(true);
          }}
        >
          Open deal
        </button>
      </header>
      {opening ? (
        <DealDialog
          company={company}
          onClose={() => {
            setOpening(false);
          }}
        />
      ) : null}
      {deals.isPending ? <p>Loading…</p> : null}
      <ErrorMessage message={deals.isError ? "Could not load Deals." : undefined} />
      {deals.data === undefined ? null : (
        <>
          {deals.data.pages[0]?.total === 0 ? (
            <p className="muted">No Deals yet.</p>
          ) : (
            <ol className="deals">
              {deals.data.pages
                .flatMap((page) => page.items)
                .map((deal) => (
                  <DealItem key={deal.id} deal={deal} company={company} shown={deal.id === shown} />
                ))}
            </ol>
          )}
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
      )}
    </section>
  );
}

/**
 * Archives a Deal on its own, with the version it was loaded at and an optional Note. It leaves
 * the Company's Deals and the pipeline, joins the Archived view, and may change its Company's
 * Relationships.
 */
function useArchive(deal: Deal, onArchived: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (note: string) =>
      api.archiveDeal(deal.id, { version: deal.version, ...noteBody(note) }),
    onSuccess: async () => {
      onArchived();
      await Promise.all(
        ["deals", "archived", "history", "company", "companies"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: async (err) => {
      // Someone else changed or archived it meanwhile: show the list as it is now.
      if (isApiProblem(err, "stale-version") || isApiProblem(err, "not-found")) {
        await queryClient.invalidateQueries({ queryKey: ["deals"] });
      }
    },
  });
}

/**
 * One Deal: its title, where it stands, when it is expected to close, who it is for and what it
 * is worth. An open one can be edited, and won or lost by the Company's Owners and Admins; a won
 * or lost one says who decided it and when. The Owners and Admins archive any of them. Its History
 * is shown on request.
 */
function DealItem({
  deal,
  company,
  shown,
}: {
  deal: Deal;
  company: { id: string; name: string };
  /** Whether a link pointed to it. */
  shown: boolean;
}): ReactElement {
  const [editing, setEditing] = useState(false);
  const [winning, setWinning] = useState(false);
  const [losing, setLosing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const archive = useArchive(deal, () => {
    setArchiving(false);
  });
  const [showHistory, setShowHistory] = useState(false);
  const historyId = useId();
  const mayDecide = useMayArchiveAt(company.id);
  const open = deal.state === "open";

  return (
    <li className="card" aria-current={shown ? "true" : undefined}>
      <h3>{deal.title}</h3>
      <p>
        {dealStanding(deal)} · closes{" "}
        <time dateTime={deal.expectedCloseDate}>{formatDueDate(deal.expectedCloseDate)}</time>
        {" · "}
        {deal.users.map(userName).join(", ")}
      </p>
      <p>
        <strong>{formatPrice(deal.total, deal.currency)}</strong>
      </p>
      <div className="actions">
        {open ? (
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
        {open && mayDecide ? (
          <>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setWinning(true);
              }}
            >
              Win
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setLosing(true);
              }}
            >
              Lose
            </button>
          </>
        ) : null}
        {mayDecide ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              archive.reset();
              setArchiving(true);
            }}
          >
            Archive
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
      {editing ? (
        <DealDialog
          company={company}
          editing={deal}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
      {winning ? (
        <WinDealDialog
          deal={deal}
          onClose={() => {
            setWinning(false);
          }}
        />
      ) : null}
      {losing ? (
        <LoseDealDialog
          deal={deal}
          onClose={() => {
            setLosing(false);
          }}
        />
      ) : null}
      {archiving ? (
        <ArchiveDialog
          title="Archive this Deal?"
          archive={archive}
          onClose={() => {
            setArchiving(false);
          }}
        >
          <p>{deal.title}</p>
          <p>
            It disappears from the pipeline and every list, and no longer counts for {company.name}
            &apos;s Relationships. An Admin or an Owner of {company.name} can restore it from the
            Archived view.
          </p>
        </ArchiveDialog>
      ) : null}
      <div id={historyId}>
        {showHistory ? <HistoryList dealId={deal.id} currency={deal.currency} /> : null}
      </div>
    </li>
  );
}

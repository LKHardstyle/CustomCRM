import type { Deal } from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { formatDueDate } from "../follow-ups.ts";
import { formatPrice } from "../money.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { DealDialog } from "./DealDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { userName } from "./InteractionDialog.tsx";

/** A Company's Deals, newest first, with a button to open one. */
export function DealList({ company }: { company: { id: string; name: string } }): ReactElement {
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
                  <DealItem key={deal.id} deal={deal} company={company} />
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
 * One Deal: its title, where it stands, when it is expected to close, who it is for and what it
 * is worth. An open one can be edited. Its History is shown on request.
 */
function DealItem({
  deal,
  company,
}: {
  deal: Deal;
  company: { id: string; name: string };
}): ReactElement {
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const historyId = useId();
  const where = deal.stage?.name ?? (deal.state === "won" ? "Won" : "Lost");

  return (
    <li className="card">
      <h3>{deal.title}</h3>
      <p>
        {where} · closes{" "}
        <time dateTime={deal.expectedCloseDate}>{formatDueDate(deal.expectedCloseDate)}</time>
        {" · "}
        {deal.users.map(userName).join(", ")}
      </p>
      <p>
        <strong>{formatPrice(deal.total, deal.currency)}</strong>
      </p>
      <div className="actions">
        {deal.state === "open" ? (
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
      {editing ? (
        <DealDialog
          company={company}
          editing={deal}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
      <div id={historyId}>
        {showHistory ? <HistoryList dealId={deal.id} currency={deal.currency} /> : null}
      </div>
    </li>
  );
}

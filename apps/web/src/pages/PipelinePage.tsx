import type { Deal, DealPipelineQuery } from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { userName } from "../components/InteractionDialog.tsx";
import { dealStanding } from "../deals.ts";
import { formatDueDate } from "../follow-ups.ts";
import { formatPrice } from "../money.ts";
import { nextOffset } from "../paging.ts";
import { useSignedInUser } from "../signedInUser.ts";

/** As many Deals as the API gives in one page, so that most pipelines load at once. */
const PIPELINE_PAGE_SIZE = 100;

/**
 * The Team's sales picture: the open Deals in a column per Stage, in the Stages' order, each with
 * its count and total; "My Deals" narrows it to the signed-in User's. Below, the won and lost
 * Deals, most recently decided first.
 *
 * With `stageId`, as a Stage shortcut opens it (#103), only that Stage's column: won and lost Deals
 * stand in no Stage, so they aren't shown.
 */
export function PipelinePage({ stageId }: { stageId?: string | undefined }): ReactElement {
  const me = useSignedInUser();
  const [mine, setMine] = useState(false);
  const mineId = useId();
  const userId = mine ? { userId: me.id } : {};
  const open = useDeals({ ...userId, ...(stageId === undefined ? {} : { stageId }) });
  const decided = useDeals({ state: ["won", "lost"], ...userId }, stageId === undefined);

  const stages = open.data?.pages
    .at(-1)
    ?.stages.filter(({ stage }) => stageId === undefined || stage.id === stageId);
  const openDeals = open.data?.pages.flatMap((page) => page.items) ?? [];
  const currency = open.data?.pages[0]?.currency;

  return (
    <>
      <header className="page-header">
        <h1>Pipeline</h1>
        <label className="checkbox" htmlFor={mineId}>
          <input
            id={mineId}
            type="checkbox"
            checked={mine}
            onChange={(event) => {
              setMine(event.target.checked);
            }}
          />
          My Deals
        </label>
        {stageId === undefined ? null : <Link to="/pipeline">Show every Stage</Link>}
      </header>
      {open.isPending ? <p>Loading…</p> : null}
      <ErrorMessage message={open.isError ? "Could not load the pipeline." : undefined} />
      {stages === undefined || currency === undefined ? null : (
        <div className="pipeline">
          {stages.map(({ stage, count, total }) => (
            <section key={stage.id} className="stage">
              <h2>{stage.name}</h2>
              <p className="muted">
                {count === 1 ? "1 Deal" : `${String(count)} Deals`} · {formatPrice(total, currency)}
              </p>
              <DealCards deals={openDeals.filter((deal) => deal.stage?.id === stage.id)} />
            </section>
          ))}
        </div>
      )}
      {open.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={open.isFetchingNextPage}
          onClick={() => {
            void open.fetchNextPage();
          }}
        >
          Show more
        </button>
      ) : null}

      {stageId === undefined ? <WonAndLost decided={decided} /> : null}
    </>
  );
}

/** The won and lost Deals, most recently decided first. */
function WonAndLost({ decided }: { decided: ReturnType<typeof useDeals> }): ReactElement {
  return (
    <section>
      <h2>Won and lost</h2>
      <ErrorMessage message={decided.isError ? "Could not load won and lost Deals." : undefined} />
      {decided.data?.pages[0]?.total === 0 ? (
        <p className="muted">No won or lost Deals yet.</p>
      ) : (
        <DealCards deals={decided.data?.pages.flatMap((page) => page.items) ?? []} />
      )}
      {decided.hasNextPage ? (
        <button
          type="button"
          className="secondary"
          disabled={decided.isFetchingNextPage}
          onClick={() => {
            void decided.fetchNextPage();
          }}
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}

/** The Deals asked for, in pages; none while not `enabled`. */
function useDeals(params: Omit<DealPipelineQuery, "limit" | "offset">, enabled = true) {
  return useInfiniteQuery({
    queryKey: ["deals", "pipeline", params],
    enabled,
    queryFn: ({ pageParam, signal }) =>
      api.dealPipeline({ ...params, limit: PIPELINE_PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });
}

/** Deals as cards: title, Company, where it stands, when it is expected to close, Users, total. */
function DealCards({ deals }: { deals: readonly Deal[] }): ReactElement | null {
  if (deals.length === 0) return null;
  return (
    <ol className="deals">
      {deals.map((deal) => (
        <li key={deal.id} className="card">
          <h3>{deal.title}</h3>
          <p>
            <Link to="/companies/$companyId" params={{ companyId: deal.company.id }}>
              {deal.company.name}
            </Link>
            {deal.state === "open" ? null : ` · ${dealStanding(deal)}`}
          </p>
          <p>
            closes{" "}
            <time dateTime={deal.expectedCloseDate}>{formatDueDate(deal.expectedCloseDate)}</time>
            {" · "}
            {deal.users.map(userName).join(", ")}
          </p>
          <p>
            <strong>{formatPrice(deal.total, deal.currency)}</strong>
          </p>
        </li>
      ))}
    </ol>
  );
}

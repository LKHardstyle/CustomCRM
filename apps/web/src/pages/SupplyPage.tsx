import type { SupplyLineItem, SupplyLinePage } from "@customcrm/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { HistoryList } from "../components/HistoryList.tsx";
import { Tabs } from "../components/Tabs.tsx";
import { formatPrice } from "../money.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";

/**
 * A Supply's own page, for every User: what the Team buys of it from each Supplier, so that their
 * prices compare, and its History.
 */
export function SupplyPage({ supplyId }: { supplyId: string }): ReactElement {
  const lines = useInfiniteQuery({
    queryKey: ["supply", supplyId, "lines"],
    queryFn: ({ pageParam, signal }) =>
      api.supplyLines(supplyId, { limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
    retry: (count, error) => !isApiProblem(error, "not-found") && count < 1,
  });

  if (lines.isPending) return <p>Loading…</p>;
  if (lines.isError) {
    const missing = isApiProblem(lines.error, "not-found");
    return (
      <section>
        <ErrorMessage
          message={
            missing
              ? "This Supply doesn't exist. It may have been merged into another."
              : "Could not load."
          }
        />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }
  const pages: SupplyLinePage[] = lines.data.pages;
  const [first] = pages;
  if (first === undefined) return <p>Loading…</p>;
  const { supply, currency } = first;
  const items = pages.flatMap((page) => page.items);

  return (
    <section>
      <header className="page-header">
        <h1>{supply.name}</h1>
      </header>
      <p className="muted">
        {supply.otherNames.length === 0 ? "" : `Also known as ${supply.otherNames.join(", ")} · `}
        counted in {supply.unit}
      </p>
      <Tabs
        tabs={[
          {
            label: "Suppliers",
            content: () => (
              <>
                {items.length === 0 ? (
                  <p>No supplier Contract lists it yet.</p>
                ) : (
                  <table aria-label="Bought from Suppliers">
                    <thead>
                      <tr>
                        <th scope="col">Supplier</th>
                        <th scope="col" className="num">
                          Quantity
                        </th>
                        <th scope="col" className="num">
                          Price per {supply.unit}
                        </th>
                        <th scope="col" className="num">
                          Amount
                        </th>
                        <th scope="col">Contract</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((line) => (
                        <LineRow
                          key={line.contract.id}
                          line={line}
                          unit={supply.unit}
                          currency={currency}
                        />
                      ))}
                    </tbody>
                  </table>
                )}
                {lines.hasNextPage ? (
                  <button
                    type="button"
                    className="secondary"
                    disabled={lines.isFetchingNextPage}
                    onClick={() => {
                      void lines.fetchNextPage();
                    }}
                  >
                    Show more
                  </button>
                ) : null}
              </>
            ),
          },
          { label: "History", content: () => <HistoryList supplyId={supply.id} /> },
        ]}
      />
    </section>
  );
}

function LineRow({
  line,
  unit,
  currency,
}: {
  line: SupplyLineItem;
  unit: string;
  currency: string;
}): ReactElement {
  return (
    <tr>
      <td>
        <Link
          to="/companies/$companyId"
          params={{ companyId: line.supplier.id }}
          search={{ contract: line.contract.id }}
        >
          {line.supplier.name}
        </Link>
      </td>
      <td className="num">
        {String(line.quantity)} {unit}
      </td>
      <td className="num">{formatPrice(line.price, currency)}</td>
      <td className="num">{formatPrice(line.amount, currency)}</td>
      <td>{line.contract.running ? "Running" : "Not running"}</td>
    </tr>
  );
}

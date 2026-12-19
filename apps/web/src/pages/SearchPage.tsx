import {
  SEARCH_KINDS,
  SEARCH_QUERY_MAX,
  SEARCH_QUERY_MIN,
  searchKindLabels,
  type SearchKind,
} from "@customcrm/shared";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, type ReactElement } from "react";
import { api } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { SearchResultLink } from "../components/SearchResultLink.tsx";
import { nextOffset, PAGE_SIZE } from "../paging.ts";

/**
 * The search results page (#64, docs/domain/search.md): one tab per kind with its count, and the
 * chosen kind's matches in rank order, a page at a time. The query and the kind are in the URL.
 * Without a kind, it opens on the first kind with results.
 */
export function SearchPage({ q, type }: { q: string; type: SearchKind | undefined }): ReactElement {
  const navigate = useNavigate();
  const id = useId();
  const query = q.trim();
  const valid = query.length >= SEARCH_QUERY_MIN && query.length <= SEARCH_QUERY_MAX;
  const kind = type ?? SEARCH_KINDS[0];
  // Widened to a string: while Companies are the only kind, comparing two kinds is always true,
  // which lint refuses.
  const selected: string = kind;

  const results = useInfiniteQuery({
    queryKey: ["search", "page", query, kind],
    queryFn: ({ pageParam, signal }) =>
      api.searchPage({ q: query, type: kind, limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
    enabled: valid,
    // The tabs stay while another kind loads.
    placeholderData: keepPreviousData,
  });
  const kinds = results.data?.pages[0]?.kinds;

  useEffect(() => {
    if (type !== undefined || kinds === undefined) return;
    const first = kinds.find((k) => k.total > 0)?.kind ?? kind;
    void navigate({ to: "/search", search: { q, type: first }, replace: true });
  }, [type, kinds, kind, q, navigate]);

  if (!valid) {
    return (
      <section>
        <header className="page-header">
          <h1>Search</h1>
        </header>
        <p>Type at least {SEARCH_QUERY_MIN} characters to search.</p>
      </section>
    );
  }

  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section>
      <header className="page-header">
        <h1>Search results for “{query}”</h1>
      </header>
      <ErrorMessage message={results.isError ? "Could not search." : undefined} />
      {kinds === undefined ? null : (
        <>
          <div role="tablist" className="tabs">
            {kinds.map((tab) => (
              <Link
                key={tab.kind}
                to="/search"
                search={{ q, type: tab.kind }}
                role="tab"
                id={`${id}-tab-${tab.kind}`}
                aria-selected={tab.kind === selected}
                aria-controls={`${id}-panel`}
                className={tab.kind === selected ? "tab selected" : "tab"}
              >
                {searchKindLabels[tab.kind]} <span className="muted">{tab.total}</span>
              </Link>
            ))}
          </div>
          <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${kind}`}>
            {results.isPlaceholderData ? null : (
              <>
                <ul className="search-results">
                  {items.map((result) => (
                    <li key={`${result.kind}-${result.id}`}>
                      <SearchResultLink result={result} />
                    </li>
                  ))}
                </ul>
                {results.data?.pages[0]?.total === 0 ? (
                  <p>
                    No {searchKindLabels[kind]} match “{query}”.
                  </p>
                ) : null}
                {results.hasNextPage ? (
                  <button
                    type="button"
                    className="secondary"
                    disabled={results.isFetchingNextPage}
                    onClick={() => {
                      void results.fetchNextPage();
                    }}
                  >
                    Show more
                  </button>
                ) : null}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

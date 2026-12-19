import { searchStateLabels, type SearchResult } from "@customcrm/shared";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";

/**
 * Where each kind of search result opens (docs/domain/search.md): a Company its page, a User their
 * Interactions list. An archived result of any kind opens in the Archived view, as archived
 * records do: on its kind's tab, found there by its title.
 */
function resultLocation(result: SearchResult) {
  if (result.state === "archived") {
    return linkOptions({ to: "/archived", search: { kind: result.kind, search: result.title } });
  }
  switch (result.kind) {
    case "company":
      return linkOptions({ to: "/companies/$companyId", params: { companyId: result.id } });
    case "user":
      return linkOptions({ to: "/interactions", search: { user: result.id } });
  }
}

/** Opens a search result, as the dropdown does when one is chosen. */
export function useOpenSearchResult(): (result: SearchResult) => void {
  const navigate = useNavigate();
  return (result) => {
    void navigate(resultLocation(result));
  };
}

/** A search result as a link to where it opens: its title, its Company and its state marker. */
export function SearchResultLink({ result }: { result: SearchResult }): ReactElement {
  return (
    <Link {...resultLocation(result)} className="search-result">
      <span>{result.title}</span>
      {result.company === null ? null : <span className="muted">{result.company.name}</span>}
      {result.state === null ? null : (
        <span className="badge">{searchStateLabels[result.state]}</span>
      )}
    </Link>
  );
}

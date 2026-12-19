import { hasAdminPowersEverywhere, searchStateLabels, type SearchResult } from "@customcrm/shared";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { formatDueDate, localDate } from "../follow-ups.ts";
import { useSignedInUser } from "../signedInUser.ts";

/**
 * A result's title as it is shown: a Contract, which has no name, by its kind and start date
 * ("Partnership Contract from 1 Feb 2026"), as the Company page names it.
 */
export function searchResultTitle(result: SearchResult): string {
  return result.kind === "contract"
    ? `${result.title} from ${formatDueDate(result.startDate)}`
    : result.title;
}

/**
 * How a result shows its state, null for one in use. A Contract is Ended once it has an end date,
 * even one still to come (#101), so it says when, as the Company page does: "Ends 31 Jan 2027"
 * while that day is after the viewer's today, "Ended 30 Jun 2026" from that day on.
 */
export function searchResultStateLabel(result: SearchResult, today: string): string | null {
  if (result.state === null) return null;
  if (result.kind === "contract" && result.state === "ended" && result.endDate !== null) {
    const day = formatDueDate(result.endDate);
    return result.endDate > today ? `Ends ${day}` : `Ended ${day}`;
  }
  return searchStateLabels[result.state];
}

/**
 * Where each kind of search result opens (docs/domain/search.md): a Company, a Contact person
 * and a Supply their pages, a Deal or a Contract its Company's page with it open, a Follow-up or
 * an Interaction its Company's page scrolled to it and highlighted, a User their Interactions list.
 * A Product opens the Catalogue in Admin settings for an Admin, who keeps Products there, showing
 * it, retired or not, scrolled to and highlighted; and its read-only page for anyone else. An archived result of
 * any kind opens in the Archived view, as archived records do: on its kind's tab, found there by
 * its title.
 */
function resultLocation(result: SearchResult, isAdmin: boolean) {
  if (result.state === "archived") {
    return linkOptions({ to: "/archived", search: { kind: result.kind, search: result.title } });
  }
  switch (result.kind) {
    case "company":
      return linkOptions({ to: "/companies/$companyId", params: { companyId: result.id } });
    case "contact-person":
      return linkOptions({
        to: "/contact-persons/$contactPersonId",
        params: { contactPersonId: result.id },
      });
    case "deal":
      return linkOptions({
        to: "/companies/$companyId",
        params: { companyId: result.company.id },
        search: { deal: result.id },
      });
    case "contract":
      return linkOptions({
        to: "/companies/$companyId",
        params: { companyId: result.company.id },
        search: { contract: result.id },
      });
    case "follow-up":
      return linkOptions({
        to: "/companies/$companyId",
        params: { companyId: result.company.id },
        search: { followUp: result.id },
      });
    case "interaction":
      return linkOptions({
        to: "/companies/$companyId",
        params: { companyId: result.company.id },
        search: { interaction: result.id },
      });
    case "product":
      return isAdmin
        ? linkOptions({ to: "/admin", search: { product: result.id } })
        : linkOptions({ to: "/products/$productId", params: { productId: result.id } });
    case "supply":
      return linkOptions({ to: "/supplies/$supplyId", params: { supplyId: result.id } });
    case "user":
      return linkOptions({ to: "/interactions", search: { user: result.id } });
  }
}

/** Whether the signed-in User opens a Product in Admin settings. */
function useIsAdmin(): boolean {
  return hasAdminPowersEverywhere(useSignedInUser().role);
}

/** Opens a search result, as the dropdown does when one is chosen. */
export function useOpenSearchResult(): (result: SearchResult) => void {
  const navigate = useNavigate();
  const isAdmin = useIsAdmin();
  return (result) => {
    void navigate(resultLocation(result, isAdmin));
  };
}

/** A search result as a link to where it opens: its title, its Company and its state marker. */
export function SearchResultLink({ result }: { result: SearchResult }): ReactElement {
  const isAdmin = useIsAdmin();
  const state = searchResultStateLabel(result, localDate(new Date()));
  return (
    <Link {...resultLocation(result, isAdmin)} className="search-result">
      <span>{searchResultTitle(result)}</span>
      {result.company === null ? null : <span className="muted">{result.company.name}</span>}
      {state === null ? null : <span className="badge">{state}</span>}
    </Link>
  );
}

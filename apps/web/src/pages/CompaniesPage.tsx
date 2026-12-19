import type { RelationshipFilterValue } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { CompanyForm } from "../components/CompanyForm.tsx";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { RelationshipFilter } from "../components/RelationshipFilter.tsx";
import { ownerNames } from "../owners.ts";
import { relationshipNames } from "../relationships.ts";
import { useDebounced } from "../useDebounced.ts";

const PAGE_SIZE = 25;

/**
 * The Companies list. Its Relationship filter lives in the page's URL, so that a Relationship
 * shortcut (#103) can open the list filtered; changing it goes back to the first page.
 */
export function CompaniesPage({
  relationship,
  onRelationshipChange,
}: {
  relationship: readonly RelationshipFilterValue[];
  onRelationshipChange: (value: RelationshipFilterValue[]) => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [setByHand, setSetByHand] = useState(false);
  const [offset, setOffset] = useState(0);
  // Back to the first page when the filter changes, from the filter or from a shortcut.
  const filterKey = relationship.join(",");
  const [offsetFilterKey, setOffsetFilterKey] = useState(filterKey);
  if (offsetFilterKey !== filterKey) {
    setOffsetFilterKey(filterKey);
    setOffset(0);
  }
  const [creating, setCreating] = useState(false);
  const debouncedSearch = useDebounced(search);

  const companies = useQuery({
    queryKey: ["companies", { search: debouncedSearch, relationship, setByHand, offset }],
    queryFn: ({ signal }) =>
      api.listCompanies(
        {
          search: debouncedSearch,
          relationship: [...relationship],
          // Sent only when ticked: left out, it filters nothing.
          ...(setByHand ? { setByHand } : {}),
          limit: PAGE_SIZE,
          offset,
        },
        signal,
      ),
    placeholderData: (previous) => previous,
  });

  const create = useMutation({
    mutationFn: api.createCompany,
    onSuccess: async (company) => {
      await queryClient.invalidateQueries({ queryKey: ["companies"] });
      await navigate({ to: "/companies/$companyId", params: { companyId: company.id } });
    },
  });

  const total = companies.data?.total ?? 0;

  return (
    <section>
      <header className="page-header">
        <h1>Companies</h1>
        {creating ? null : (
          <button
            type="button"
            onClick={() => {
              setCreating(true);
            }}
          >
            New company
          </button>
        )}
      </header>

      {creating ? (
        <div className="card">
          <h2>New company</h2>
          <CompanyForm
            submitLabel="Create company"
            onSubmit={(values) => create.mutateAsync(values)}
            onCancel={() => {
              setCreating(false);
            }}
          />
        </div>
      ) : null}

      <label className="search">
        <span className="visually-hidden">Search companies</span>
        <input
          type="search"
          placeholder="Search by name or city"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
        />
      </label>

      <RelationshipFilter value={relationship} onChange={onRelationshipChange} />

      <label className="checkbox filter-toggle">
        <input
          type="checkbox"
          checked={setByHand}
          onChange={(event) => {
            setSetByHand(event.target.checked);
            setOffset(0);
          }}
        />{" "}
        Set by hand
      </label>

      <ErrorMessage message={companies.isError ? "Could not load companies." : undefined} />

      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">City</th>
            <th scope="col">Relationships</th>
            <th scope="col">Owners</th>
            <th scope="col" className="num">
              Contact persons
            </th>
          </tr>
        </thead>
        <tbody>
          {companies.data?.items.map((company) => (
            <tr key={company.id}>
              <td>
                <Link to="/companies/$companyId" params={{ companyId: company.id }}>
                  {company.name}
                </Link>
              </td>
              <td>{company.city ?? ""}</td>
              <td>{relationshipNames(company.relationships)}</td>
              <td>{ownerNames(company.owners)}</td>
              <td className="num">{company.contactPersonCount}</td>
            </tr>
          ))}
          {companies.data?.items.length === 0 ? (
            <tr>
              <td colSpan={5}>No companies found.</td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <nav className="pager" aria-label="Pages">
        <button
          type="button"
          className="secondary"
          disabled={offset === 0}
          onClick={() => {
            setOffset(Math.max(0, offset - PAGE_SIZE));
          }}
        >
          Previous
        </button>
        <span>
          {total === 0
            ? "0"
            : `${String(offset + 1)}–${String(Math.min(offset + PAGE_SIZE, total))}`}{" "}
          of {total}
        </span>
        <button
          type="button"
          className="secondary"
          disabled={offset + PAGE_SIZE >= total}
          onClick={() => {
            setOffset(offset + PAGE_SIZE);
          }}
        >
          Next
        </button>
      </nav>
    </section>
  );
}

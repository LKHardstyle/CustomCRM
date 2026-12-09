import { useQuery } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { useDebounced } from "../useDebounced.ts";

interface Props {
  /** What the chosen company is for, such as "Move to company". */
  label: string;
  /** A company not to offer, such as the one a Contact person already works for. */
  excludeId?: string;
  onPick: (companyId: string, name: string) => void;
}

/** Search-as-you-type chooser of active companies; scales to any number of companies. */
export function CompanyPicker({ label, excludeId, onPick }: Props): ReactElement {
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search);
  const results = useQuery({
    queryKey: ["companies", { search: debounced, picker: true }],
    queryFn: ({ signal }) => api.listCompanies({ search: debounced, limit: 10 }, signal),
    enabled: debounced.trim() !== "",
  });

  return (
    <div className="picker">
      <label>
        {label}
        <input
          type="search"
          placeholder="Type a company name"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
      </label>
      <ul>
        {results.data?.items
          .filter((company) => company.id !== excludeId)
          .map((company) => (
            <li key={company.id}>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  onPick(company.id, company.name);
                }}
              >
                {company.name}
              </button>
            </li>
          ))}
      </ul>
    </div>
  );
}

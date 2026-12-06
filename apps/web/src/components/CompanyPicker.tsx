import { useQuery } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { useDebounced } from "../useDebounced.ts";

interface Props {
  excludeId: string;
  onPick: (companyId: string, name: string) => void;
}

/** Search-as-you-type company chooser; scales to any number of companies. */
export function CompanyPicker({ excludeId, onPick }: Props): ReactElement {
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
        Move to company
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

import {
  SEARCH_QUERY_MAX,
  SEARCH_QUERY_MIN,
  searchKindLabels,
  type SearchResult,
} from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { DIRECTION_LABELS, formatMoment, KIND_LABELS } from "../interactions.ts";
import { useDebounced } from "../useDebounced.ts";

/** Whether a key press lands in a field where the User is typing text. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * The search box in the app header (#64, docs/domain/search.md). `/` (outside other fields) and
 * Ctrl+K open it. It searches a moment after the User stops typing, from 2 characters, and shows
 * the best matches of each kind in a dropdown, moved through with the arrow keys.
 */
export function HeaderSearch(): ReactElement {
  const navigate = useNavigate();
  const listboxId = useId();
  const optionId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number | undefined>(undefined);

  const q = useDebounced(text.trim());
  const searching = q.length >= SEARCH_QUERY_MIN;
  const results = useQuery({
    queryKey: ["search", q],
    queryFn: ({ signal }) => api.search({ q }, signal),
    enabled: searching,
  });
  const groups = searching ? (results.data?.groups ?? []) : [];
  const options = groups.flatMap((group) => group.results);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const slash =
        event.key === "/" && !event.ctrlKey && !event.metaKey && !isTyping(event.target);
      const ctrlK = event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey);
      if (!slash && !ctrlK) return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  function openResult(result: SearchResult): void {
    setOpen(false);
    setSelected(undefined);
    input.current?.blur();
    switch (result.kind) {
      case "company":
        void navigate({ to: "/companies/$companyId", params: { companyId: result.id } });
        return;
      case "interaction":
        // Its Company's page, scrolled to it and marked.
        void navigate({
          to: "/companies/$companyId",
          params: { companyId: result.company.id },
          search: { interaction: result.id },
        });
        return;
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      setOpen(false);
      setSelected(undefined);
      return;
    }
    if (options.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setSelected((current) =>
        current === undefined
          ? step === 1
            ? 0
            : options.length - 1
          : (current + step + options.length) % options.length,
      );
      return;
    }
    if (event.key === "Enter") {
      const result = selected === undefined ? undefined : options[selected];
      if (result === undefined) return;
      event.preventDefault();
      openResult(result);
    }
  }

  const showDropdown = open && searching && results.data !== undefined;
  let index = 0;
  return (
    <div className="header-search" role="search">
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-label="Search"
        aria-expanded={showDropdown}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={
          showDropdown && selected !== undefined ? `${optionId}-${String(selected)}` : undefined
        }
        placeholder="Search (/)"
        maxLength={SEARCH_QUERY_MAX}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
          setSelected(undefined);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
      />
      {showDropdown ? (
        <div className="search-dropdown card">
          {groups.length === 0 ? (
            <p className="muted">Nothing matches “{q}”.</p>
          ) : (
            <div role="listbox" id={listboxId} aria-label="Search results">
              {groups.map((group) => (
                <div key={group.kind} role="group" aria-label={searchKindLabels[group.kind]}>
                  <div className="search-group-heading" aria-hidden="true">
                    {searchKindLabels[group.kind]}
                  </div>
                  {group.results.map((result) => {
                    const position = index++;
                    return (
                      <div
                        key={`${result.kind}-${result.id}`}
                        id={`${optionId}-${String(position)}`}
                        role="option"
                        aria-selected={position === selected}
                        className="search-option"
                        // Before the box loses focus and closes the dropdown.
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                        onClick={() => {
                          openResult(result);
                        }}
                      >
                        <ResultRow result={result} />
                      </div>
                    );
                  })}
                  {/* Opens the results page once it exists (#64). */}
                  <div className="search-see-all muted">See all {group.total}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** What a result shows in the dropdown: its title, and for some kinds what tells it apart. */
function ResultRow({ result }: { result: SearchResult }): ReactElement {
  switch (result.kind) {
    case "company":
      return <>{result.title}</>;
    case "interaction": {
      const facts = [
        KIND_LABELS[result.interactionKind],
        DIRECTION_LABELS[result.direction],
        formatMoment(result.happenedAt),
        result.company.name,
        result.contactPersons.map((cp) => `${cp.firstName} ${cp.lastName}`).join(", "),
      ];
      return (
        <>
          <div>{result.title}</div>
          <div className="muted">{facts.filter((fact) => fact !== "").join(" · ")}</div>
        </>
      );
    }
  }
}

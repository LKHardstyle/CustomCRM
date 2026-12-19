import {
  SEARCH_QUERY_MAX,
  SEARCH_QUERY_MIN,
  searchKindLabels,
  searchStateLabels,
  type SearchResult,
  type SearchShortcut,
} from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { formatDueDate, localDate } from "../follow-ups.ts";
import { DIRECTION_LABELS, formatMoment, KIND_LABELS } from "../interactions.ts";
import { useDebounced } from "../useDebounced.ts";
import {
  searchResultStateLabel,
  searchResultTitle,
  useOpenSearchResult,
} from "./SearchResultLink.tsx";

/** Whether a key press lands in a field where the User is typing text. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** What a shortcut says (#103): "Stage: Proposal · 12 open Deals". */
function shortcutLabel(shortcut: SearchShortcut): string {
  const { count } = shortcut;
  return shortcut.kind === "stage"
    ? `Stage: ${shortcut.name} · ${String(count)} open ${count === 1 ? "Deal" : "Deals"}`
    : `Relationship: ${shortcut.name} · ${String(count)} ${count === 1 ? "Company" : "Companies"}`;
}

/**
 * The search box in the app header (#64, docs/domain/search.md). `/` (outside other fields) and
 * Ctrl+K open it. It searches a moment after the User stops typing, from 2 characters, and shows
 * the best matches of each kind in a dropdown, moved through with the arrow keys.
 */
export function HeaderSearch(): ReactElement {
  const navigate = useNavigate();
  const openSearchResult = useOpenSearchResult();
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
  const shortcuts = searching ? (results.data?.shortcuts ?? []) : [];
  const groups = searching ? (results.data?.groups ?? []) : [];
  /** What each option opens, in the order shown: the shortcuts, then each group's results. */
  const options: (() => void)[] = [
    ...shortcuts.map((shortcut) => () => {
      openShortcut(shortcut);
    }),
    ...groups.flatMap((group) =>
      group.results.map((result) => () => {
        openResult(result);
      }),
    ),
  ];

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

  function close(): void {
    setOpen(false);
    setSelected(undefined);
    input.current?.blur();
  }

  /** A Stage opens the pipeline filtered to it; a Relationship, the Companies list filtered to it. */
  function openShortcut(shortcut: SearchShortcut): void {
    close();
    if (shortcut.kind === "stage") {
      void navigate({ to: "/pipeline", search: { stage: shortcut.id } });
    } else {
      void navigate({ to: "/", search: { relationship: [shortcut.relationship] } });
    }
  }

  function openResult(result: SearchResult): void {
    close();
    openSearchResult(result);
  }

  /**
   * The results page on the first kind with results. Before the dropdown has answered for what
   * was typed, the page picks that kind itself.
   */
  function openResultsPage(): void {
    const typed = text.trim();
    if (typed.length < SEARCH_QUERY_MIN) return;
    const first = typed === q ? results.data?.groups[0]?.kind : undefined;
    close();
    void navigate({
      to: "/search",
      search: { q: typed, ...(first === undefined ? {} : { type: first }) },
    });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      setOpen(false);
      setSelected(undefined);
      return;
    }
    if (event.key === "Enter" && selected === undefined) {
      event.preventDefault();
      openResultsPage();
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
      const openSelected = selected === undefined ? undefined : options[selected];
      if (openSelected === undefined) return;
      event.preventDefault();
      openSelected();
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
          {shortcuts.length === 0 && groups.length === 0 ? (
            <p className="muted">Nothing matches “{q}”.</p>
          ) : (
            <div role="listbox" id={listboxId} aria-label="Search results">
              {shortcuts.length === 0 ? null : (
                <div role="group" aria-label="Shortcuts">
                  {shortcuts.map((shortcut) => {
                    const position = index++;
                    return (
                      <div
                        key={shortcut.kind === "stage" ? shortcut.id : shortcut.relationship}
                        id={`${optionId}-${String(position)}`}
                        role="option"
                        aria-selected={position === selected}
                        className="search-option search-shortcut"
                        // Before the box loses focus and closes the dropdown.
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                        onClick={() => {
                          openShortcut(shortcut);
                        }}
                      >
                        {shortcutLabel(shortcut)}
                      </div>
                    );
                  })}
                </div>
              )}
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
                  <Link
                    to="/search"
                    search={{ q, type: group.kind }}
                    className="search-see-all"
                    aria-label={`See all ${String(group.total)} ${searchKindLabels[group.kind]}`}
                    // Before the box loses focus and closes the dropdown.
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={close}
                  >
                    See all {group.total}
                  </Link>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** What a result shows: its title, then what tells it apart from others of the same title. */
function ResultRow({ result }: { result: SearchResult }): ReactElement {
  switch (result.kind) {
    case "follow-up":
      return (
        <>
          <div>{result.title}</div>
          <div className="muted search-option-details">
            {result.company.name} · Due {formatDueDate(result.dueDate)}
            {result.state === "done" ? <span className="badge">Done</span> : null}
          </div>
        </>
      );
    case "deal":
    case "contract": {
      const state = searchResultStateLabel(result, localDate(new Date()));
      return (
        <>
          {searchResultTitle(result)} <span className="muted">{result.company.name}</span>
          {state === null ? null : (
            <>
              {" "}
              <span className="muted">{state}</span>
            </>
          )}
        </>
      );
    }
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
    case "contact-person":
      return (
        <>
          {result.title}
          <span className="muted"> · {result.company.name}</span>
          {result.state === null ? null : (
            <>
              {" "}
              <span className="muted">{searchStateLabels[result.state]}</span>
            </>
          )}
        </>
      );
    case "company":
    case "product":
    case "supply":
    case "user":
      return (
        <>
          {result.title}
          {result.state === null ? null : (
            <>
              {" "}
              <span className="muted">{searchStateLabels[result.state]}</span>
            </>
          )}
        </>
      );
  }
}

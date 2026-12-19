import {
  SEARCH_QUERY_MAX,
  SEARCH_QUERY_MIN,
  searchKindLabels,
  searchStateLabels,
  type SearchResult,
  type SearchShortcut,
} from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { useDebounced } from "../useDebounced.ts";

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
    switch (result.kind) {
      case "company":
        void navigate({ to: "/companies/$companyId", params: { companyId: result.id } });
        return;
      case "user":
        void navigate({ to: "/interactions", search: { user: result.id } });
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
                        {result.title}
                        {result.state === null ? null : (
                          <>
                            {" "}
                            <span className="muted">{searchStateLabels[result.state]}</span>
                          </>
                        )}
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

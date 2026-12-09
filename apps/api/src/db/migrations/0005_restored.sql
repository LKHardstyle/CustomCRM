-- Restoring archived Companies and Contact persons (see GLOSSARY.md, Restored): History records
-- it as its own kind of change. Existing entries are only checked, never changed (ADR 0005).

alter table history_entries drop constraint history_entries_kind_check;

alter table history_entries add constraint history_entries_kind_check
  check (kind in ('created', 'edited', 'moved', 'archived', 'restored'));

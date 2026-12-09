-- Notes on archiving and restoring: an Admin's optional note, kept on the History entry and shown
-- to every User. Like the rest of an entry it can never be changed (ADR 0005).

alter table history_entries add column note text;

alter table history_entries add constraint history_entries_note_check check (
  note is null or (
    -- Trimmed plain text, as the API accepts it.
    char_length(note) between 1 and 500
    and note = btrim(note)
    -- Only archives and restores take a note.
    and kind in ('archived', 'restored')
    -- A Contact person's entry made along with their Company shows the Company's note, which is
    -- stored once, on the Company's entry.
    and cascaded_from is null
  )
);

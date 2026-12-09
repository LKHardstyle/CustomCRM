import { NOTE_MAX_LENGTH } from "@customcrm/shared";
import { useId, type ReactElement } from "react";

/**
 * An Admin's optional note on an archive or restore. Everyone reads it in History and nobody can
 * change it (ADR 0005), so the hint says so before anything is written about a person.
 */
export function NoteField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="field">
      <label htmlFor={id}>Note (optional)</label>
      <textarea
        id={id}
        name="note"
        rows={3}
        maxLength={NOTE_MAX_LENGTH}
        value={value}
        aria-describedby={hintId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <span id={hintId} className="muted">
        Visible to everyone in History. Can&apos;t be changed later.
      </span>
    </div>
  );
}

/** The note as the API takes it: left out when blank. The API trims it too. */
export function noteBody(note: string): { note?: string } {
  const trimmed = note.trim();
  return trimmed === "" ? {} : { note: trimmed };
}

import { NOTE_MAX_LENGTH } from "@customcrm/shared";
import type { ReactElement } from "react";
import { TextAreaField } from "./TextAreaField.tsx";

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
  return (
    <TextAreaField
      label="Note (optional)"
      name="note"
      maxLength={NOTE_MAX_LENGTH}
      value={value}
      onChange={onChange}
      hint="Visible to everyone in History. Can't be changed later."
    />
  );
}

/** The note as the API takes it: left out when blank. The API trims it too. */
export function noteBody(note: string): { note?: string } {
  const trimmed = note.trim();
  return trimmed === "" ? {} : { note: trimmed };
}

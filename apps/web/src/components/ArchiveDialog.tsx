import { useState, type ReactElement, type ReactNode } from "react";
import { failureMessage } from "../forms.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { NoteField } from "./NoteField.tsx";

/** Asks before archiving, with room for an optional note; keeps it open to show a failure. */
export function ArchiveDialog({
  title,
  archive,
  onClose,
  children,
}: {
  title: string;
  archive: { mutate: (note: string) => void; isPending: boolean; error: unknown };
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  const [note, setNote] = useState("");
  return (
    <Dialog title={title}>
      {children}
      <NoteField value={note} onChange={setNote} />
      <ErrorMessage message={failureMessage(archive.error)} />
      <div className="actions">
        <button
          type="button"
          className="danger"
          disabled={archive.isPending}
          onClick={() => {
            archive.mutate(note);
          }}
        >
          Archive
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

import type { ReactElement } from "react";

export function ErrorMessage({ message }: { message: string | undefined }): ReactElement | null {
  if (message === undefined) return null;
  return (
    <p role="alert" className="error">
      {message}
    </p>
  );
}

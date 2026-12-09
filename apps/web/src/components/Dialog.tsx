import { useId, type ReactElement, type ReactNode } from "react";

/** A modal dialog, named by its title. */
export function Dialog({ title, children }: { title: string; children: ReactNode }): ReactElement {
  const titleId = useId();
  return (
    <div className="overlay">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="card dialog">
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

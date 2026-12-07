import { useEffect, useRef } from "react";
import { onSessionEvent, type SessionEvent } from "./api.ts";

/** Calls `listener` whenever any API request reports `event`, while the component is mounted. */
export function useSessionEvent(event: SessionEvent, listener: () => void): void {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(
    () =>
      onSessionEvent((happened) => {
        if (happened === event) latest.current();
      }),
    [event],
  );
}

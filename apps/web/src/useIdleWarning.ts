import { IDLE_LIMIT_SECONDS, IDLE_WARNING_SECONDS, type SessionStatus } from "@customcrm/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSessionEvent } from "./useSessionEvent.ts";

/** Ask again a moment after the limit, so the API has certainly ended the session. */
const PAST_LIMIT_MS = 1000;

/** After a check fails (the API can't be reached), try again this much later. */
const RETRY_MS = 30_000;

/**
 * Whether to warn the User that their session is about to end for inactivity.
 *
 * "Who am I" is the authority on the time left, because the User's other tabs and devices keep
 * the same session alive. This tab asks again when the warning would be due and, once warning,
 * just after the limit, which then answers 401. In between, every request of this tab that
 * counts as activity moves the limit forward and dismisses the warning. Requests wait while the
 * tab is hidden, so a background tab never extends its own session.
 */
export function useIdleWarning(session: UseQueryResult<SessionStatus>, enabled: boolean): boolean {
  const [lastActivityAt, setLastActivityAt] = useState<number | undefined>(undefined);
  useSessionEvent("activity", () => {
    setLastActivityAt(Date.now());
  });

  const { data, dataUpdatedAt, errorUpdatedAt, isError, refetch } = session;
  const activitySinceCheck = lastActivityAt !== undefined && lastActivityAt > dataUpdatedAt;
  const warning =
    enabled &&
    data !== undefined &&
    !activitySinceCheck &&
    data.idleExpiresInSeconds <= IDLE_WARNING_SECONDS;

  let deadline: number | undefined;
  if (activitySinceCheck) deadline = lastActivityAt + IDLE_LIMIT_SECONDS * 1000;
  else if (data !== undefined) deadline = dataUpdatedAt + data.idleExpiresInSeconds * 1000;

  useEffect(() => {
    if (!enabled || deadline === undefined) return;
    const checkAt = warning ? deadline + PAST_LIMIT_MS : deadline - IDLE_WARNING_SECONDS * 1000;
    const timer = setTimeout(
      () => {
        void refetch();
      },
      Math.max(isError ? RETRY_MS : 0, checkAt - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [enabled, deadline, warning, refetch, isError, errorUpdatedAt]);

  return warning;
}

import { IDLE_WARNING_SECONDS, type User } from "@customcrm/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, isApiProblem, onSessionEvent } from "./api.ts";

/** Ask again a moment after the limit, so the API has certainly ended the Session. */
const PAST_LIMIT_MS = 1000;

/** After a check fails (the API can't be reached), try again this much later. */
const RETRY_MS = 30_000;

/** The signed-in User's Session, as this tab knows it. */
export type SessionView =
  | { state: "loading" }
  /** Never signed in on this page. */
  | { state: "signed-out" }
  /** The API could not be reached to find out. */
  | { state: "unreachable" }
  | {
      state: "active";
      user: User;
      /** The Companies the User owns, active or archived. */
      ownedCompanyIds: readonly string[];
      /** The Session is about to end for inactivity: warn the User. */
      warning: boolean;
      /** Was active, and a request has since answered 401. */
      ended: boolean;
    };

/** Seconds left until the idle limit, as of a moment (epoch milliseconds). */
interface TimeLeft {
  seconds: number;
  at: number;
}

/**
 * The Session of the signed-in User. The API is the only authority on the time left until the
 * idle limit: "who am I" reports it, and so does every answer to a request whose Session was
 * active. The newest report wins, so this tab never works out which requests count as activity.
 *
 * The User's other tabs and devices keep the same Session alive, so this tab asks "who am I"
 * again when the warning would be due and, once warning, just after the limit, which then
 * answers 401. Requests wait while the tab is hidden, so a background tab never extends its
 * own Session.
 */
export function useSession(): SessionView {
  const session = useQuery({
    queryKey: ["session"],
    queryFn: ({ signal }) => api.me(signal),
    retry: false,
  });
  const [reported, setReported] = useState<TimeLeft | undefined>(undefined);
  const [endedReported, setEndedReported] = useState(false);
  useEffect(
    () =>
      onSessionEvent((event) => {
        if (event.kind === "ended") setEndedReported(true);
        else setReported({ seconds: event.seconds, at: Date.now() });
      }),
    [],
  );

  const { data, dataUpdatedAt, error, errorUpdatedAt, isError, refetch } = session;
  const checked: TimeLeft | undefined =
    data === undefined ? undefined : { seconds: data.idleExpiresInSeconds, at: dataUpdatedAt };
  const latest =
    reported !== undefined && (checked === undefined || reported.at > checked.at)
      ? reported
      : checked;

  const ended = endedReported && data !== undefined;
  const watching = !ended && latest !== undefined;
  const warning = watching && latest.seconds <= IDLE_WARNING_SECONDS;
  const deadline = latest === undefined ? undefined : latest.at + latest.seconds * 1000;

  useEffect(() => {
    if (!watching || deadline === undefined) return;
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
  }, [watching, deadline, warning, refetch, isError, errorUpdatedAt]);

  if (data === undefined) {
    if (isApiProblem(error, "no-session")) return { state: "signed-out" };
    return isError ? { state: "unreachable" } : { state: "loading" };
  }
  return {
    state: "active",
    user: data.user,
    ownedCompanyIds: data.ownedCompanyIds,
    warning,
    ended,
  };
}

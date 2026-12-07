import { roleLabels, type Role } from "@customcrm/shared";

/**
 * An error that is safe to show to the client. Anything else becomes a generic 500.
 */
export class HttpProblem extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string | undefined;

  constructor(status: number, title: string, detail?: string) {
    super(detail ?? title);
    this.name = "HttpProblem";
    this.status = status;
    this.title = title;
    this.detail = detail;
  }
}

export const notFound = (what: string): HttpProblem =>
  new HttpProblem(404, "Not Found", `${what} does not exist or has been archived.`);

export const unauthorized = (): HttpProblem =>
  new HttpProblem(401, "Unauthorized", "You are not signed in, or your session has ended.");

export const roleRequired = (role: Role): HttpProblem =>
  new HttpProblem(
    403,
    "Forbidden",
    `Only a User with the ${roleLabels[role]} Role can do this. Ask one if it needs doing.`,
  );

export const entraUnavailable = (): HttpProblem =>
  new HttpProblem(
    503,
    "Service Unavailable",
    "Your access can't be checked right now. Please try again in a few minutes.",
  );

export const missingCsrfHeader = (): HttpProblem =>
  new HttpProblem(403, "Forbidden", "The request was refused. Reload the page and try again.");

export const staleVersion = (): HttpProblem =>
  new HttpProblem(
    409,
    "Conflict",
    "Someone else changed this record since you loaded it. Reload and try again.",
  );

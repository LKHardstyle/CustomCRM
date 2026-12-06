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

export const staleVersion = (): HttpProblem =>
  new HttpProblem(
    409,
    "Conflict",
    "Someone else changed this record since you loaded it. Reload and try again.",
  );

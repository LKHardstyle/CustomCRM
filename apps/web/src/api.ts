import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  companyPageSchema,
  companySchema,
  employeePageSchema,
  employeeSchema,
  healthSchema,
  problemSchema,
  sessionStatusSchema,
  type Company,
  type CompanyCreate,
  type CompanyPage,
  type CompanyUpdate,
  type DevSignIn,
  type Employee,
  type EmployeeCreate,
  type EmployeePage,
  type EmployeeUpdate,
  type Health,
  type ListQuery,
  type Problem,
  type SessionStatus,
} from "@customcrm/shared";
import { z } from "zod";

/** A failed API call. `problem` carries the server's RFC 9457 details when available. */
export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem | undefined;

  constructor(status: number, problem?: Problem) {
    super(problem?.detail ?? problem?.title ?? `Request failed (${String(status)})`);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
  }
}

/** What the API told the app about the session, as it happens. */
export type SessionEvent =
  /** The API took a signed-in request (even one it refused), so the idle limit moved forward. */
  | "activity"
  /** A request answered 401: the session has ended (or never existed). */
  | "ended";

const sessionListeners = new Set<(event: SessionEvent) => void>();

/** Listens to session events of every request; returns a function that stops listening. */
export function onSessionEvent(listener: (event: SessionEvent) => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function emit(event: SessionEvent): void {
  for (const listener of sessionListeners) listener(event);
}

/**
 * Resolves once the tab is visible. A tab in the background makes no requests, so a forgotten
 * tab really goes idle instead of keeping the session alive.
 */
function whenVisible(signal: AbortSignal | undefined): Promise<void> {
  if (document.visibilityState !== "hidden") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = (): void => {
      document.removeEventListener("visibilitychange", onChange);
      signal?.removeEventListener("abort", onAbort);
    };
    const onChange = (): void => {
      if (document.visibilityState === "hidden") return;
      done();
      resolve();
    };
    const onAbort = (): void => {
      done();
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
    };
    document.addEventListener("visibilitychange", onChange);
    signal?.addEventListener("abort", onAbort);
  });
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
  /**
   * Whether the API counts this request as activity for the idle limit. Signed-in requests do,
   * except asking who is signed in; requests without a session don't.
   */
  activity?: boolean;
}

async function request<T extends z.ZodType>(
  schema: T,
  path: string,
  init: RequestOptions = {},
): Promise<z.output<T>> {
  await whenVisible(init.signal);
  const res = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    headers: {
      accept: "application/json",
      // Sent on every request; the API refuses data-changing requests without it (CSRF).
      [CSRF_HEADER]: CSRF_HEADER_VALUE,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    credentials: "same-origin",
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });

  // Like the API: any answer but 401 to a signed-in request counts as activity.
  if (res.status === 401) emit("ended");
  else if (init.activity ?? true) emit("activity");
  if (!res.ok) {
    const parsed = problemSchema.safeParse(await res.json().catch(() => undefined));
    throw new ApiError(res.status, parsed.success ? parsed.data : undefined);
  }
  // Every response is validated: the client never trusts shapes blindly.
  return schema.parse(res.status === 204 ? null : await res.json());
}

function query(params: ListQuery): string {
  const search = new URLSearchParams();
  if (params.search !== undefined && params.search !== "") search.set("search", params.search);
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.offset !== undefined) search.set("offset", String(params.offset));
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

const noContent = z.null();

export const api = {
  health: (signal?: AbortSignal): Promise<Health> =>
    request(healthSchema, "/health/ready", { signal, activity: false }),

  me: (signal?: AbortSignal): Promise<SessionStatus> =>
    request(sessionStatusSchema, "/auth/me", { signal, activity: false }),
  devSignIn: (body: DevSignIn): Promise<SessionStatus> =>
    request(sessionStatusSchema, "/auth/dev-sign-in", { method: "POST", body, activity: false }),
  signOut: (): Promise<null> =>
    request(noContent, "/auth/sign-out", { method: "POST", activity: false }),

  listCompanies: (params: ListQuery, signal?: AbortSignal): Promise<CompanyPage> =>
    request(companyPageSchema, `/companies${query(params)}`, { signal }),
  getCompany: (id: string, signal?: AbortSignal): Promise<Company> =>
    request(companySchema, `/companies/${encodeURIComponent(id)}`, { signal }),
  createCompany: (body: CompanyCreate): Promise<Company> =>
    request(companySchema, "/companies", { method: "POST", body }),
  updateCompany: (id: string, body: CompanyUpdate): Promise<Company> =>
    request(companySchema, `/companies/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  archiveCompany: (id: string, version: number): Promise<null> =>
    request(noContent, `/companies/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body: { version },
    }),

  listEmployees: (
    companyId: string,
    params: ListQuery,
    signal?: AbortSignal,
  ): Promise<EmployeePage> =>
    request(
      employeePageSchema,
      `/companies/${encodeURIComponent(companyId)}/employees${query(params)}`,
      { signal },
    ),
  createEmployee: (companyId: string, body: EmployeeCreate): Promise<Employee> =>
    request(employeeSchema, `/companies/${encodeURIComponent(companyId)}/employees`, {
      method: "POST",
      body,
    }),
  updateEmployee: (id: string, body: EmployeeUpdate): Promise<Employee> =>
    request(employeeSchema, `/employees/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  archiveEmployee: (id: string, version: number): Promise<null> =>
    request(noContent, `/employees/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body: { version },
    }),
};

import {
  PROBLEM_STATUS,
  problemType,
  type Company,
  type ContactPerson,
  type HistoryEntry,
  type HistoryPage,
  type ProblemName,
  type User,
} from "@customcrm/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRouter } from "../src/router.tsx";

const COMPANY: Company = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Acme GmbH",
  legalName: null,
  vatId: "DE123456789",
  website: "https://acme.example",
  street: null,
  postalCode: "10115",
  city: "Berlin",
  countryCode: "DE",
  contactPersonCount: 1,
  createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:00:00.000Z",
  version: 1,
};

const CONTACT_PERSON: ContactPerson = {
  id: "22222222-2222-4222-8222-222222222222",
  companyId: COMPANY.id,
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  phone: null,
  jobTitle: "Engineer",
  createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:00:00.000Z",
  version: 1,
};

const ADA: User = {
  id: "33333333-3333-4333-8333-333333333333",
  displayName: "Ada Lovelace",
  email: "ada@example.com",
  role: "admin",
};

/** Answer of "who am I": the User and the time left until the idle limit. */
const session = (user: User = ADA, idleExpiresInSeconds = 3600) => ({ user, idleExpiresInSeconds });

type Handler = (url: URL, init: RequestInit) => Response;

/** An RFC 9457 problem answer, typed as the API types it. */
function problem(
  name: ProblemName,
  extra: { detail?: string; errors?: { path: string; message: string }[] } = {},
): Response {
  const status = PROBLEM_STATUS[name];
  return Response.json(
    { type: problemType(name), title: name, status, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

let calls: { method: string; path: string; body: unknown; headers: Headers }[];
let leave: ReturnType<typeof vi.fn<(url: string) => void>>;

/** Stubs the API. Unless a test says otherwise, Ada is signed in as an Admin. */
function mockApi(handlers: Record<string, Handler>): void {
  const all: Record<string, Handler> = {
    "GET /api/auth/me": () => Response.json(session()),
    ...handlers,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, "http://localhost");
      const method = init.method ?? "GET";
      calls.push({
        method,
        path: url.pathname,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        headers: new Headers(init.headers),
      });
      const handler = all[`${method} ${url.pathname}`];
      return Promise.resolve(handler === undefined ? problem("not-found") : handler(url, init));
    }),
  );
}

function renderAt(path: string): void {
  const router = createAppRouter({ leave });
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [path] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls = [];
  leave = vi.fn<(url: string) => void>();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("companies page", () => {
  it("lists companies with their Contact person counts", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
    });
    renderAt("/");
    const row = (await screen.findByRole("link", { name: "Acme GmbH" })).closest("tr");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("Berlin")).toBeDefined();
    expect(within(row as HTMLElement).getByText("1")).toBeDefined();
  });

  it("validates a new company in the browser before sending it", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    await user.type(screen.getByLabelText("Website"), "javascript:alert(1)");
    await user.click(screen.getByRole("button", { name: "Create company" }));

    expect(screen.getByLabelText("Name *").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Website").getAttribute("aria-invalid")).toBe("true");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("marks the name as taken when the API says it is", async () => {
    const taken = "A company with this name already exists.";
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "POST /api/companies": () =>
        problem("duplicate", { detail: taken, errors: [{ path: "/name", message: taken }] }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    await user.type(screen.getByLabelText("Name *"), "Acme GmbH");
    await user.click(screen.getByRole("button", { name: "Create company" }));

    const name = screen.getByLabelText("Name *");
    await vi.waitFor(() => {
      expect(name.getAttribute("aria-invalid")).toBe("true");
    });
    expect(screen.getByText(taken)).toBeDefined();
    // Said once, at the field.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "Acme GmbH",
      legalName: "",
      vatId: "",
      website: "",
      street: "",
      postalCode: "",
      city: "",
      countryCode: "",
    });
  });
});

describe("company page", () => {
  beforeEach(() => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`PATCH /api/companies/${COMPANY.id}`]: () =>
        problem("stale-version", {
          detail: "Someone else changed this record since you loaded it. Reload and try again.",
        }),
    });
  });

  const companyLoads = () =>
    calls.filter((c) => c.method === "GET" && c.path === `/api/companies/${COMPANY.id}`).length;

  it("shows company details and its Contact persons", async () => {
    renderAt(`/companies/${COMPANY.id}`);
    expect(await screen.findByRole("heading", { name: "Acme GmbH" })).toBeDefined();
    expect(await screen.findByText("Ada Lovelace")).toBeDefined();
    const website = screen.getByRole("link", { name: "https://acme.example" });
    expect(website.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("sends the loaded version and reports a concurrent edit", async () => {
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const city = screen.getByLabelText("City");
    await user.clear(city);
    await user.type(city, "Hamburg");
    await user.click(screen.getByRole("button", { name: "Save company" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/Someone else changed/);
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      city: "Hamburg",
      version: 1,
    });
    // Loads the company again, with the other change and its new version.
    await vi.waitFor(() => {
      expect(companyLoads()).toBe(2);
    });
  });

  it("marks a taken name without reloading the company", async () => {
    const taken = "A company with this name already exists.";
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`PATCH /api/companies/${COMPANY.id}`]: () =>
        problem("duplicate", { detail: taken, errors: [{ path: "/name", message: taken }] }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save company" }));

    await vi.waitFor(() => {
      expect(screen.getByLabelText("Name *").getAttribute("aria-invalid")).toBe("true");
    });
    expect(companyLoads()).toBe(1);
  });

  it("offers an Admin the archive buttons", async () => {
    renderAt(`/companies/${COMPANY.id}`);
    await screen.findByText("Ada Lovelace", { selector: ".contact-person *" });
    // One for the Company, one for its Contact person.
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(2);
  });

  it("hides the archive buttons from a Member", async () => {
    mockApi({
      "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    await screen.findByText("Ada Lovelace", { selector: ".contact-person *" });
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("shows a friendly message for a malformed company id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderAt("/companies/not-a-uuid");
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be shown/);
    // Only the session is checked; the malformed id never reaches the contacts API.
    expect(calls.map((c) => c.path)).toEqual(["/api/auth/me"]);
  });
});

/** The element at `index`; fails the test if there is none. */
function nth(elements: HTMLElement[], index: number): HTMLElement {
  const element = elements[index];
  if (element === undefined) throw new Error(`No element at ${String(index)}`);
  return element;
}

describe("History", () => {
  const GRACE = { id: "44444444-4444-4444-8444-444444444444", displayName: "Grace Hopper" };
  const GLOBEX = "55555555-5555-4555-8555-555555555555";
  const ARCHIVE_ENTRY = "66666666-6666-4666-8666-666666666666";

  const entry = (overrides: Partial<HistoryEntry>): HistoryEntry => ({
    id: crypto.randomUUID(),
    kind: "edited",
    at: "2026-12-07T12:00:00.000Z",
    author: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
    changes: [],
    alongWithCompany: null,
    contactPersons: [],
    ...overrides,
  });

  const page = (items: HistoryEntry[], companyNames: Record<string, string> = {}): HistoryPage => ({
    startsAt: "2026-12-01T12:00:00.000Z",
    items,
    total: items.length,
    companyNames,
  });

  it("shows a Company's History: who changed what, from what to what, since when", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json(
          page([
            entry({
              kind: "archived",
              contactPersons: [{ id: CONTACT_PERSON.id, firstName: "Ada", lastName: "Lovelace" }],
            }),
            entry({
              author: { ...GRACE, deactivated: true },
              changes: [{ field: "city", old: "Hamburg", new: "Berlin" }],
            }),
            entry({ kind: "created", changes: [{ field: "name", old: null, new: "Acme GmbH" }] }),
          ]),
        ),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(within(history).getByText("History starts on 1 December 2026.")).toBeDefined();
    const items = within(history).getAllByRole("listitem");
    expect(items.map((item) => item.querySelector("h3")?.textContent)).toEqual([
      "Archived by Ada Lovelace",
      "Edited by Grace Hopper (no longer has access)",
      "Created by Ada Lovelace",
    ]);
    expect(items[0]?.textContent).toContain("Along with it: Ada Lovelace");
    expect(within(nth(items, 1)).getByRole("row", { name: /City/ }).textContent).toBe(
      "CityHamburgBerlin",
    );
    // The Contact persons are on the other tab.
    expect(screen.queryByRole("button", { name: "Add Contact person" })).toBeNull();
  });

  it("shows a Contact person's moves by Company name, and archives along with their Company", async () => {
    mockApi({
      [`GET /api/contact-persons/${CONTACT_PERSON.id}`]: () => Response.json(CONTACT_PERSON),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/contact-persons/${CONTACT_PERSON.id}/history`]: () =>
        Response.json(
          page(
            [
              entry({
                kind: "archived",
                alongWithCompany: { companyId: COMPANY.id, entryId: ARCHIVE_ENTRY },
              }),
              entry({
                kind: "moved",
                changes: [
                  { field: "companyId", old: GLOBEX, new: COMPANY.id },
                  { field: "jobTitle", old: null, new: "Engineer" },
                ],
              }),
            ],
            { [GLOBEX]: "Globex", [COMPANY.id]: "Acme GmbH" },
          ),
        ),
    });
    renderAt(`/contact-persons/${CONTACT_PERSON.id}`);
    expect(await screen.findByRole("heading", { name: "Ada Lovelace" })).toBeDefined();
    expect(await screen.findByRole("link", { name: "Acme GmbH" })).toBeDefined();

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "History" }));
    const history = await screen.findByRole("tabpanel", { name: "History" });
    const items = within(history).getAllByRole("listitem");
    expect(items[0]?.querySelector("h3")?.textContent).toBe(
      "Archived along with Acme GmbH by Ada Lovelace",
    );
    expect(items[1]?.querySelector("h3")?.textContent).toBe("Moved by Ada Lovelace");
    expect(within(nth(items, 1)).getByRole("row", { name: /Company/ }).textContent).toBe(
      "CompanyGlobexAcme GmbH",
    );
    expect(within(nth(items, 1)).getByRole("row", { name: /Job title/ }).textContent).toBe(
      "Job title–Engineer",
    );
  });

  it("loads older changes on request, so every change can be reached", async () => {
    const all = Array.from({ length: 3 }, (_, i) =>
      entry({ changes: [{ field: "city", old: null, new: `City ${String(i)}` }] }),
    );
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
      [`GET /api/companies/${COMPANY.id}/history`]: (url) => {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        // Pages of two, as if the API's limit were two.
        return Response.json({ ...page(all.slice(offset, offset + 2)), total: all.length });
      },
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));
    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(await within(history).findAllByRole("listitem")).toHaveLength(2);

    await user.click(within(history).getByRole("button", { name: "Show older changes" }));
    await vi.waitFor(() => {
      expect(within(history).getAllByRole("listitem")).toHaveLength(3);
    });
    expect(within(history).getByText("City 2")).toBeDefined();
    expect(within(history).queryByRole("button", { name: "Show older changes" })).toBeNull();
  });

  it("links each Contact person on a Company page to their own page", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    expect((await screen.findByRole("link", { name: "Ada Lovelace" })).getAttribute("href")).toBe(
      `/contact-persons/${CONTACT_PERSON.id}`,
    );
  });
});

const unauthorized: Handler = () => problem("no-session");

describe("signing in", () => {
  it("sends a User without a session to sign in, returning to the page they asked for", async () => {
    mockApi({ "GET /api/auth/me": unauthorized });
    renderAt(`/companies/${COMPANY.id}?tab=people`);

    await vi.waitFor(() => {
      expect(leave).toHaveBeenCalledWith(
        `/api/auth/sign-in?returnTo=${encodeURIComponent(`/companies/${COMPANY.id}?tab=people`)}`,
      );
    });
    expect(calls.map((c) => c.path)).toEqual(["/api/auth/me"]);
  });

  it("shows the signed-in User's name and Role in the header", async () => {
    mockApi({ "GET /api/companies": () => Response.json({ items: [], total: 0 }) });
    renderAt("/");
    expect(await screen.findByText("Ada Lovelace")).toBeDefined();
    expect(screen.getByText("Admin")).toBeDefined();
  });

  it("signs out of this device", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "POST /api/auth/sign-out": () => new Response(null, { status: 204 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByText("You have signed out.")).toBeDefined();
    expect(screen.getByRole("link", { name: "Sign in again" }).getAttribute("href")).toBe(
      "/api/auth/sign-in",
    );
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/auth/sign-out")).toBe(true);
  });
});

describe("sign-in outcomes", () => {
  it("tells someone without access to contact IT, without calling the API", async () => {
    mockApi({});
    renderAt("/no-access");
    expect(await screen.findByRole("heading", { name: "No access to the CRM" })).toBeDefined();
    expect(screen.getByText(/contact IT/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("offers to try again after a failed sign-in, returning to the page asked for", async () => {
    mockApi({});
    renderAt(`/sign-in-failed?returnTo=${encodeURIComponent(`/companies/${COMPANY.id}`)}`);
    expect(await screen.findByRole("heading", { name: "Sign-in failed" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Try again" }).getAttribute("href")).toBe(
      `/api/auth/sign-in?returnTo=${encodeURIComponent(`/companies/${COMPANY.id}`)}`,
    );
    expect(calls).toEqual([]);
  });

  it("never offers to return to another site", async () => {
    mockApi({});
    renderAt(`/sign-in-failed?returnTo=${encodeURIComponent("https://evil.example/")}`);
    expect((await screen.findByRole("link", { name: "Try again" })).getAttribute("href")).toBe(
      `/api/auth/sign-in?returnTo=${encodeURIComponent("/")}`,
    );
  });
});

describe("development sign-in", () => {
  beforeEach(() => {
    mockApi({
      "POST /api/auth/dev-sign-in": () => Response.json(session()),
      "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
    });
  });

  async function signInAs(returnTo: string): Promise<void> {
    renderAt(`/dev-sign-in?returnTo=${encodeURIComponent(returnTo)}`);
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Name *");
    await user.clear(name);
    await user.type(name, "Ada Lovelace");
    const email = screen.getByLabelText("Email *");
    await user.clear(email);
    await user.type(email, "ada@example.com");
    await user.selectOptions(screen.getByLabelText("Role"), "Admin");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
  }

  it("signs in as a fake User and Role and returns to the page asked for", async () => {
    await signInAs(`/companies/${COMPANY.id}`);

    expect(await screen.findByRole("heading", { name: "Acme GmbH" })).toBeDefined();
    const signIn = calls.find((c) => c.path === "/api/auth/dev-sign-in");
    expect(signIn?.body).toMatchObject({
      displayName: "Ada Lovelace",
      email: "ada@example.com",
      role: "admin",
    });
    expect(signIn?.headers.get("x-crm-csrf")).toBe("1");
  });

  it("never returns to another site", async () => {
    await signInAs("https://evil.example/");
    expect(await screen.findByRole("heading", { name: "Companies" })).toBeDefined();
    expect(leave).not.toHaveBeenCalled();
  });
});

describe("requests", () => {
  it("carry the CSRF header", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "POST /api/companies": () => Response.json(COMPANY, { status: 201 }),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    await user.type(screen.getByLabelText("Name *"), "Acme GmbH");
    await user.click(screen.getByRole("button", { name: "Create company" }));

    await screen.findByRole("heading", { name: "Acme GmbH" });
    const create = calls.find((c) => c.method === "POST" && c.path === "/api/companies");
    expect(create?.headers.get("x-crm-csrf")).toBe("1");
  });
});

describe("idle limit", () => {
  const warning = () => screen.queryByText(/Your session will end soon/);

  /** An answer to an active session: the API tells the time left until the idle limit. */
  const active = (res: Response, secondsLeft: number): Response => {
    res.headers.set("x-crm-idle-expires-in", String(secondsLeft));
    return res;
  };

  it("warns 5 minutes before the idle limit; continuing to work dismisses it", async () => {
    mockApi({
      "GET /api/auth/me": () => Response.json(session(ADA, 290)),
      "GET /api/companies": () => active(Response.json({ items: [COMPANY], total: 1 }), 3600),
    });
    renderAt("/");
    expect(await screen.findByText(/Your session will end soon/)).toBeDefined();

    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), "Acme");
    await vi.waitFor(() => {
      expect(warning()).toBeNull();
    });
  });

  it("counts a refused request as activity when the API says so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // The company is gone, so the only requests after "who am I" answer 404.
    mockApi({
      "GET /api/auth/me": () => Response.json(session(ADA, 290)),
      [`GET /api/companies/${COMPANY.id}`]: () => active(problem("not-found"), 3600),
    });
    renderAt(`/companies/${COMPANY.id}`);
    await vi.waitFor(() => {
      expect(calls.some((c) => c.path === `/api/companies/${COMPANY.id}`)).toBe(true);
    });
    await vi.waitFor(() => {
      expect(warning()).toBeNull();
    });
  });

  it("keeps warning after an answer that doesn't report the time left", async () => {
    mockApi({
      "GET /api/auth/me": () => Response.json(session(ADA, 290)),
      // Such as a failure before the API looked at the Session.
      "GET /api/companies": () => problem("internal-error"),
    });
    renderAt("/");
    expect(await screen.findByText(/Your session will end soon/)).toBeDefined();
    await vi.waitFor(() => {
      expect(calls.some((c) => c.path === "/api/companies")).toBe(true);
    });
    expect(await screen.findByText("Could not load companies.")).toBeDefined();
    expect(warning()).not.toBeNull();
  });

  it("warns when the idle limit approaches without activity", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    let secondsLeft = 3600;
    mockApi({
      "GET /api/auth/me": () => Response.json(session(ADA, secondsLeft)),
      "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
    });
    renderAt("/");
    await screen.findByRole("link", { name: "Acme GmbH" });
    expect(warning()).toBeNull();

    secondsLeft = 300;
    await vi.advanceTimersByTimeAsync(55 * 60_000);
    expect(await screen.findByText(/Your session will end soon/)).toBeDefined();
  });

  it("doesn't warn while another tab keeps the session alive", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    mockApi({
      // Another tab is working, so whenever this one asks, the full hour is left.
      "GET /api/auth/me": () => Response.json(session(ADA, 3600)),
      "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
    });
    renderAt("/");
    await screen.findByRole("link", { name: "Acme GmbH" });
    await vi.advanceTimersByTimeAsync(56 * 60_000);
    expect(calls.filter((c) => c.path === "/api/auth/me").length).toBeGreaterThan(1);
    expect(warning()).toBeNull();
  });

  it("tells the User their session has ended and brings them back to the same page", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`PATCH /api/companies/${COMPANY.id}`]: unauthorized,
    });
    renderAt(`/companies/${COMPANY.id}?tab=people`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save company" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Your session has ended, sign in again");
    expect(leave).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Sign in again" }));
    expect(leave).toHaveBeenCalledWith(
      `/api/auth/sign-in?returnTo=${encodeURIComponent(`/companies/${COMPANY.id}?tab=people`)}`,
    );
  });

  it("makes no API requests while its tab is hidden", async () => {
    let visibility: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    mockApi({ "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }) });
    renderAt("/");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByRole("link", { name: "Acme GmbH" })).toBeDefined();
  });
});

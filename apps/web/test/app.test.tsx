import {
  PROBLEM_STATUS,
  SEARCH_KINDS,
  problemType,
  type ArchivedCompany,
  type ArchivedContactPerson,
  type ArchivedContract,
  type ArchivedDeal,
  type ArchivedFollowUp,
  type ArchivedInteraction,
  type Company,
  type ContactPerson,
  type Contract,
  type ContractPage,
  type PartnershipContract,
  type Deal,
  type DealPage,
  type DealPipeline,
  type FollowUp,
  type FollowUpPage,
  type HistoryEntry,
  type HistoryPage,
  type Interaction,
  type InteractionPage,
  type ProblemName,
  type SearchDropdown,
  type SearchPage,
  type SearchResult,
  type Product,
  type SalesContract,
  type Stage,
  type SupplierContract,
  type Supply,
  type SupplyLineItem,
  type SupplyLinePage,
  type SupplyPage,
  type User,
} from "@customcrm/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  owners: [],
  relationships: [],
  relationshipsSetByHand: [],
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

/** Answer of "who am I": the User, the time left until the idle limit, and the Companies they own. */
const session = (
  user: User = ADA,
  idleExpiresInSeconds = 3600,
  ownedCompanyIds: string[] = [],
) => ({
  user,
  idleExpiresInSeconds,
  ownedCompanyIds,
});

type Handler = (url: URL, init: RequestInit) => Response;

/** An RFC 9457 problem answer, typed as the API types it. */
function problem(
  name: ProblemName,
  extra: {
    detail?: string;
    errors?: { path: string; message: string }[];
    clash?: { record: "company" | "contact-person"; id: string; name: string };
  } = {},
): Response {
  const status = PROBLEM_STATUS[name];
  return Response.json(
    { type: problemType(name), title: name, status, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

let calls: { method: string; path: string; search: string; body: unknown; headers: Headers }[];
let leave: ReturnType<typeof vi.fn<(url: string) => void>>;
/** The elements the app scrolled into view, in order. jsdom doesn't scroll, so this stands in. */
let scrolled: Element[];

/**
 * Unless a test says otherwise, there are no Follow-ups: every list of them is empty, and so is
 * the navigation count.
 */
function noFollowUps(method: string, path: string): Handler | undefined {
  if (method !== "GET") return undefined;
  if (path === "/api/follow-ups/count") return () => Response.json({ count: 0 });
  if (path.endsWith("/follow-ups")) return () => Response.json({ items: [], total: 0 });
  return undefined;
}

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
        search: url.search,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        headers: new Headers(init.headers),
      });
      const handler = all[`${method} ${url.pathname}`] ?? noFollowUps(method, url.pathname);
      return Promise.resolve(handler === undefined ? problem("not-found") : handler(url, init));
    }),
  );
}

function renderAt(path: string): ReturnType<typeof createAppRouter> {
  const router = createAppRouter({ leave });
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [path] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  calls = [];
  leave = vi.fn<(url: string) => void>();
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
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
      "GET /api/users": () => Response.json({ items: [] }),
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
      ownerIds: [],
    });
  });
});

describe("company page", () => {
  beforeEach(() => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      "GET /api/users": () => Response.json({ items: [] }),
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

  it("archives a Contact person with an optional note, warning that everyone can read it", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`POST /api/contact-persons/${CONTACT_PERSON.id}/archive`]: () =>
        new Response(null, { status: 204 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    const item = (
      await screen.findByText("Ada Lovelace", { selector: ".contact-person *" })
    ).closest("li") as HTMLElement;
    await user.click(within(item).getByRole("button", { name: "Archive" }));

    const dialog = screen.getByRole("dialog", { name: "Archive Ada Lovelace?" });
    const note = within(dialog).getByRole("textbox", { name: "Note (optional)" });
    expect(note.getAttribute("maxlength")).toBe("500");
    const hint = within(dialog).getByText(
      "Visible to everyone in History. Can't be changed later.",
    );
    expect(note.getAttribute("aria-describedby")).toBe(hint.id);
    await user.type(note, "Left the company.");
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));

    await vi.waitFor(() => {
      expect(calls.find((c) => c.path.endsWith("/archive"))?.body).toEqual({
        version: 1,
        note: "Left the company.",
      });
    });
  });

  it("archives a Company with its Contact persons, and a note", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`POST /api/companies/${COMPANY.id}/archive`]: () => new Response(null, { status: 204 }),
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    const header = (await screen.findByRole("heading", { name: "Acme GmbH" })).closest(
      "header",
    ) as HTMLElement;
    await user.click(within(header).getByRole("button", { name: "Archive" }));

    const dialog = screen.getByRole("dialog", { name: "Archive Acme GmbH?" });
    expect(dialog.textContent).toContain("1 Contact person is archived along with it.");
    await user.type(within(dialog).getByRole("textbox", { name: "Note (optional)" }), "Insolvent.");
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));

    await vi.waitFor(() => {
      expect(calls.find((c) => c.path.endsWith("/archive"))?.body).toEqual({
        version: 1,
        note: "Insolvent.",
      });
    });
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

  it("offers an Owner who is a Member the archive buttons at their own Company, saying who can restore", async () => {
    mockApi({
      "GET /api/auth/me": () =>
        Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    await screen.findByText("Ada Lovelace", { selector: ".contact-person *" });
    const buttons = screen.getAllByRole("button", { name: "Archive" });
    expect(buttons).toHaveLength(2);

    await userEvent.setup().click(nth(buttons, 1));
    const dialog = screen.getByRole("dialog", { name: "Archive Ada Lovelace?" });
    expect(dialog.textContent).toContain(
      "An Admin or an Owner of this Company can restore them from the Archived view.",
    );
  });

  it("shows a friendly message for a malformed company id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderAt("/companies/not-a-uuid");
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be shown/);
    // Only the session is checked; the malformed id never reaches the contacts API.
    expect(calls.map((c) => c.path)).toEqual(["/api/auth/me"]);
  });
});

describe("Owners", () => {
  const BEN_USER = { id: "44444444-4444-4444-8444-444444444444", displayName: "Ben Bauer" };
  const CLARA_USER = { id: "55555555-5555-4555-8555-555555555555", displayName: "Clara Weiss" };
  const MEMBER: User = { ...ADA, role: "member" };
  const owner = (user: { id: string; displayName: string }, deactivated = false) => ({
    ...user,
    deactivated,
  });
  /** The active Users to choose from, as the API lists them. */
  const users = () =>
    Response.json({
      items: [owner({ id: ADA.id, displayName: ADA.displayName }), owner(BEN_USER)],
    });

  function companyAt(company: Company, me: User = ADA): void {
    mockApi({
      "GET /api/auth/me": () => Response.json(session(me)),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(company),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
      [`PATCH /api/companies/${COMPANY.id}`]: () => Response.json(company),
      "GET /api/users": users,
    });
    renderAt(`/companies/${COMPANY.id}`);
  }

  const patchBody = () => calls.find((c) => c.method === "PATCH")?.body;

  it("lists each Company's Owners in a column, a Deactivated one marked", async () => {
    mockApi({
      "GET /api/companies": () =>
        Response.json({
          items: [{ ...COMPANY, owners: [owner(BEN_USER), owner(CLARA_USER, true)] }],
          total: 1,
        }),
    });
    renderAt("/");
    expect(await screen.findByRole("columnheader", { name: "Owners" })).toBeDefined();
    const row = (await screen.findByRole("link", { name: "Acme GmbH" })).closest("tr");
    expect(
      within(row as HTMLElement).getByText("Ben Bauer, Clara Weiss (no longer has access)"),
    ).toBeDefined();
  });

  it("shows a Company's Owners on its page, or that it has none", async () => {
    companyAt({ ...COMPANY, owners: [owner(BEN_USER), owner(CLARA_USER, true)] });
    const owners = await screen.findByText("Ben Bauer, Clara Weiss (no longer has access)");
    expect(owners.previousElementSibling?.textContent).toBe("Owners");
    cleanup();

    companyAt(COMPANY);
    expect((await screen.findByText("Owners")).nextElementSibling?.textContent).toBe("None");
  });

  it("shows a Member who isn't an Owner the Owners read-only when editing, and keeps them", async () => {
    companyAt({ ...COMPANY, owners: [owner(BEN_USER)] }, MEMBER);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Save company" });
    expect(within(form).getByText("Ben Bauer")).toBeDefined();
    expect(
      within(form).getByText("Only an Admin or an Owner can change the Owners."),
    ).toBeDefined();
    // No Owner picker: nobody to tick or untick.
    expect(within(form).queryByRole("group", { name: "Owners" })).toBeNull();
    expect(within(form).queryByRole("checkbox", { name: "Ben Bauer" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save company" }));
    await vi.waitFor(() => {
      expect(patchBody()).toBeDefined();
    });
    expect(patchBody()).not.toHaveProperty("ownerIds");
  });

  it("lets an Admin pick any active User, themselves included", async () => {
    companyAt({ ...COMPANY, owners: [owner(BEN_USER)] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const owners = await screen.findByRole("group", { name: "Owners" });
    const ben = await within(owners).findByRole("checkbox", { name: "Ben Bauer" });
    expect((ben as HTMLInputElement).checked).toBe(true);
    await user.click(within(owners).getByRole("checkbox", { name: "Ada Lovelace" }));
    await user.click(ben);
    await user.click(screen.getByRole("button", { name: "Save company" }));

    await vi.waitFor(() => {
      expect(patchBody()).toMatchObject({ ownerIds: [ADA.id], version: 1 });
    });
  });

  it("lets an Owner who is a Member remove themselves, and keeps a Deactivated Owner until removed", async () => {
    companyAt(
      {
        ...COMPANY,
        owners: [owner({ id: ADA.id, displayName: ADA.displayName }), owner(CLARA_USER, true)],
      },
      MEMBER,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const owners = await screen.findByRole("group", { name: "Owners" });
    await within(owners).findByRole("checkbox", { name: "Ben Bauer" });
    const clara = within(owners).getByRole("checkbox", {
      name: "Clara Weiss (no longer has access)",
    });
    expect((clara as HTMLInputElement).checked).toBe(true);
    await user.click(within(owners).getByRole("checkbox", { name: "Ada Lovelace" }));
    await user.click(screen.getByRole("button", { name: "Save company" }));

    await vi.waitFor(() => {
      expect(patchBody()).toMatchObject({ ownerIds: [CLARA_USER.id] });
    });
  });

  it("never offers a Member themselves when creating a Company", async () => {
    mockApi({
      "GET /api/auth/me": () => Response.json(session(MEMBER)),
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/users": users,
      "POST /api/companies": () => Response.json(COMPANY, { status: 201 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const owners = await screen.findByRole("group", { name: "Owners" });
    await user.click(await within(owners).findByRole("checkbox", { name: "Ben Bauer" }));
    expect(within(owners).queryByRole("checkbox", { name: "Ada Lovelace" })).toBeNull();
    await user.type(screen.getByLabelText("Name *"), "Globex");
    await user.click(screen.getByRole("button", { name: "Create company" }));

    await vi.waitFor(() => {
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
        name: "Globex",
        ownerIds: [BEN_USER.id],
      });
    });
  });
});

describe("Relationships", () => {
  function companyAt(company: Company): void {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(company),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
      [`PATCH /api/companies/${COMPANY.id}`]: () => Response.json(company),
      "GET /api/users": () => Response.json({ items: [] }),
    });
    renderAt(`/companies/${COMPANY.id}`);
  }

  const patchBody = () => calls.find((c) => c.method === "PATCH")?.body;

  it("lists each Company's Relationships in a column, or that they are not set", async () => {
    mockApi({
      "GET /api/companies": () =>
        Response.json({
          items: [
            { ...COMPANY, relationships: ["customer", "supplier"] },
            { ...COMPANY, id: "66666666-6666-4666-8666-666666666666", name: "Initech" },
          ],
          total: 2,
        }),
    });
    renderAt("/");
    expect(await screen.findByRole("columnheader", { name: "Relationships" })).toBeDefined();
    const acme = (await screen.findByRole("link", { name: "Acme GmbH" })).closest("tr");
    expect(within(acme as HTMLElement).getByText("Customer, Supplier")).toBeDefined();
    const initech = screen.getByRole("link", { name: "Initech" }).closest("tr");
    expect(within(initech as HTMLElement).getByText("Not set")).toBeDefined();
  });

  it("shows a Company's Relationships on its page, or that they are not set", async () => {
    companyAt({ ...COMPANY, relationships: ["former-customer", "partner"] });
    const relationships = await screen.findByText("Former customer, Partner");
    expect(relationships.previousElementSibling?.textContent).toBe("Relationships");
    cleanup();

    companyAt(COMPANY);
    expect((await screen.findByText("Relationships")).nextElementSibling?.textContent).toBe(
      "Not set",
    );
  });

  it("marks each Relationship still set by hand, with a hint that they come from Deals and Contracts", async () => {
    companyAt({
      ...COMPANY,
      relationships: ["customer", "partner", "supplier"],
      relationshipsSetByHand: ["customer", "supplier"],
    });
    const relationships = (await screen.findByText("Relationships")).nextElementSibling;
    expect(relationships?.textContent).toBe(
      "Customer (set by hand), Partner, Supplier (set by hand)",
    );
    expect(
      screen.getByText(
        "Relationships follow from this company's Deals and Contracts. Those set by hand stay until a Deal or Contract decides them.",
      ),
    ).toBeDefined();
    cleanup();

    companyAt({ ...COMPANY, relationships: ["customer"] });
    expect(
      await screen.findByText("Relationships follow from this company's Deals and Contracts."),
    ).toBeDefined();
    expect(screen.queryByText(/set by hand/)).toBeNull();
  });

  it("offers no Relationship picker when editing a Company, and sends none", async () => {
    companyAt({ ...COMPANY, relationships: ["prospect"], relationshipsSetByHand: ["prospect"] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("group", { name: "Relationships" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save company" }));

    await vi.waitFor(() => {
      expect(patchBody()).toMatchObject({ version: 1 });
    });
    expect(patchBody()).not.toHaveProperty("relationships");
  });

  it("offers no Relationship picker when creating a Company, and sends none", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/users": () => Response.json({ items: [] }),
      "POST /api/companies": () => Response.json(COMPANY, { status: 201 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    expect(screen.queryByRole("group", { name: "Relationships" })).toBeNull();
    await user.type(screen.getByLabelText("Name *"), "Globex");
    await user.click(screen.getByRole("button", { name: "Create company" }));

    await vi.waitFor(() => {
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ name: "Globex" });
    });
    expect(calls.find((c) => c.method === "POST")?.body).not.toHaveProperty("relationships");
  });

  describe("filtering the Companies list", () => {
    /** The `relationship` parameters of the last Companies list request. */
    const lastFilter = () =>
      new URLSearchParams(calls.filter((c) => c.path === "/api/companies").at(-1)?.search).getAll(
        "relationship",
      );

    it("filters by one or more Relationships, sent once each, with search and from the first page", async () => {
      mockApi({
        "GET /api/companies": (url) =>
          Response.json(
            url.searchParams.has("relationship")
              ? { items: [{ ...COMPANY, relationships: ["customer"] }], total: 1 }
              : { items: [COMPANY], total: 60 },
          ),
      });
      renderAt("/");
      const user = userEvent.setup();
      await screen.findByText("1–25 of 60");
      await user.click(screen.getByRole("button", { name: "Next" }));
      await screen.findByText("26–50 of 60");

      const filter = screen.getByRole("group", { name: "Relationship" });
      await user.click(within(filter).getByRole("checkbox", { name: "Supplier" }));
      await user.click(within(filter).getByRole("checkbox", { name: "Customer" }));

      expect(await screen.findByText("1–1 of 1")).toBeDefined();
      expect(lastFilter()).toEqual(["customer", "supplier"]);
      expect(new URLSearchParams(calls.at(-1)?.search).get("offset")).toBe("0");

      await user.type(screen.getByRole("searchbox"), "acme");
      await vi.waitFor(() => {
        const params = new URLSearchParams(calls.at(-1)?.search);
        expect(params.get("search")).toBe("acme");
        expect(params.getAll("relationship")).toEqual(["customer", "supplier"]);
      });

      // Unticking every value lists every Company again.
      await user.click(within(filter).getByRole("checkbox", { name: "Supplier" }));
      await user.click(within(filter).getByRole("checkbox", { name: "Customer" }));
      await vi.waitFor(() => {
        expect(calls.at(-1)?.search).toBe("?search=acme&limit=25&offset=0");
      });
    });

    it('offers "Not set", alone or with a Relationship', async () => {
      mockApi({
        "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
      });
      renderAt("/");
      const user = userEvent.setup();
      const filter = await screen.findByRole("group", { name: "Relationship" });
      expect(
        within(filter)
          .getAllByRole("checkbox")
          .map((box) => box.closest("label")?.textContent.trim()),
      ).toEqual([
        "Prospect",
        "Customer",
        "Former customer",
        "Partner",
        "Supplier",
        "Former supplier",
        "Not set",
      ]);

      await user.click(within(filter).getByRole("checkbox", { name: "Not set" }));
      await vi.waitFor(() => {
        expect(lastFilter()).toEqual(["none"]);
      });
      await user.click(within(filter).getByRole("checkbox", { name: "Prospect" }));
      await vi.waitFor(() => {
        expect(lastFilter()).toEqual(["prospect", "none"]);
      });
    });

    it("lists only Companies with a Relationship set by hand, with the Relationship filter and search, from the first page", async () => {
      mockApi({
        "GET /api/companies": (url) =>
          Response.json(
            url.searchParams.get("setByHand") === "true"
              ? {
                  items: [
                    {
                      ...COMPANY,
                      relationships: ["customer"],
                      relationshipsSetByHand: ["customer"],
                    },
                  ],
                  total: 1,
                }
              : { items: [COMPANY], total: 60 },
          ),
      });
      renderAt("/");
      const user = userEvent.setup();
      await screen.findByText("1–25 of 60");
      await user.click(screen.getByRole("button", { name: "Next" }));
      await screen.findByText("26–50 of 60");

      await user.click(screen.getByRole("checkbox", { name: "Set by hand" }));
      expect(await screen.findByText("1–1 of 1")).toBeDefined();
      let params = new URLSearchParams(calls.at(-1)?.search);
      expect(params.get("setByHand")).toBe("true");
      expect(params.get("offset")).toBe("0");

      const filter = screen.getByRole("group", { name: "Relationship" });
      await user.click(within(filter).getByRole("checkbox", { name: "Customer" }));
      await user.type(screen.getByRole("searchbox"), "acme");
      await vi.waitFor(() => {
        params = new URLSearchParams(calls.at(-1)?.search);
        expect(params.get("search")).toBe("acme");
        expect(params.getAll("relationship")).toEqual(["customer"]);
        expect(params.get("setByHand")).toBe("true");
      });

      // Unticking it lists every Company again; it isn't sent at all then.
      await user.click(within(filter).getByRole("checkbox", { name: "Customer" }));
      await user.click(screen.getByRole("checkbox", { name: "Set by hand" }));
      await vi.waitFor(() => {
        expect(calls.at(-1)?.search).toBe("?search=acme&limit=25&offset=0");
      });
    });

    it("is not offered in the Archived view", async () => {
      mockApi({
        "GET /api/archived/companies": () => Response.json({ items: [], total: 0 }),
        "GET /api/archived/contact-persons": () => Response.json({ items: [], total: 0 }),
      });
      renderAt("/archived");
      await screen.findByRole("searchbox", { name: "Search archived companies" });
      expect(screen.queryByRole("group", { name: "Relationship" })).toBeNull();
    });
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
    note: null,
    contactPersons: [],
    cause: null,
    ...overrides,
  });

  const page = (
    items: HistoryEntry[],
    companyNames: Record<string, string> = {},
    causes: HistoryPage["causes"] = { deals: {}, contracts: {} },
  ): HistoryPage => ({
    startsAt: "2026-12-01T12:00:00.000Z",
    items,
    total: items.length,
    companyNames,
    causes,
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

  it("names each Owner added or removed as a change of its own", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json(
          page([
            entry({
              changes: [
                { field: "owners", old: "Grace Hopper", new: null },
                { field: "owners", old: null, new: "Ada Lovelace" },
              ],
            }),
          ]),
        ),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(
      within(await within(history).findByRole("table"))
        .getAllByRole("row")
        .map((row) => row.textContent),
    ).toEqual(["FieldBeforeAfter", "OwnerGrace Hopper–", "Owner–Ada Lovelace"]);
  });

  it("names each Relationship added or removed as a change of its own", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json(
          page([
            entry({
              changes: [
                { field: "relationships", old: "prospect", new: null },
                { field: "relationships", old: null, new: "former-customer" },
              ],
            }),
          ]),
        ),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(
      within(await within(history).findByRole("table"))
        .getAllByRole("row")
        .map((row) => row.textContent),
    ).toEqual(["FieldBeforeAfter", "RelationshipProspect–", "Relationship–Former customer"]);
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

  it("shows a restore into another Company as one entry, and restores along with a Company", async () => {
    mockApi({
      [`GET /api/contact-persons/${CONTACT_PERSON.id}`]: () => Response.json(CONTACT_PERSON),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/contact-persons/${CONTACT_PERSON.id}/history`]: () =>
        Response.json(
          page(
            [
              entry({
                kind: "restored",
                changes: [{ field: "companyId", old: GLOBEX, new: COMPANY.id }],
              }),
              entry({
                kind: "restored",
                alongWithCompany: { companyId: GLOBEX, entryId: ARCHIVE_ENTRY },
              }),
            ],
            { [GLOBEX]: "Globex", [COMPANY.id]: "Acme GmbH" },
          ),
        ),
    });
    renderAt(`/contact-persons/${CONTACT_PERSON.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));
    const history = await screen.findByRole("tabpanel", { name: "History" });
    const items = within(history).getAllByRole("listitem");
    expect(items.map((item) => item.querySelector("h3")?.textContent)).toEqual([
      "Restored, into Acme GmbH (was Globex) by Ada Lovelace",
      "Restored along with Globex by Ada Lovelace",
    ]);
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

describe("Interactions", () => {
  const BEN = { id: "77777777-7777-4777-8777-777777777777", displayName: "Ben Bauer" };
  const TOM = {
    id: "88888888-8888-4888-8888-888888888888",
    firstName: "Tom",
    lastName: "Meier",
  };
  const GLOBEX = { id: "99999999-9999-4999-8999-999999999999", name: "Globex" };

  const interaction = (overrides: Partial<Interaction>): Interaction => ({
    id: crypto.randomUUID(),
    company: { id: COMPANY.id, name: COMPANY.name },
    contactPersons: [
      {
        id: CONTACT_PERSON.id,
        firstName: "Ada",
        lastName: "Lovelace",
        archived: false,
        movedAway: false,
      },
    ],
    users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
    kind: "call",
    direction: "outgoing",
    outcome: "reached",
    happenedAt: "2026-12-02T09:00:00.000Z",
    summary: null,
    unanswered: false,
    markedAnswered: false,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
    ...overrides,
  });

  const page = (items: Interaction[]): InteractionPage => ({ items, total: items.length });

  /** The headings of the listed Interactions, in order. */
  const headings = (panel: HTMLElement): (string | null | undefined)[] =>
    within(panel)
      .getAllByRole("listitem")
      .map((item) => item.querySelector("h3")?.textContent);

  it("lists a Company's Interactions, each with a heading built from its facts", async () => {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
        Response.json(
          page([
            interaction({
              kind: "meeting",
              direction: "incoming",
              contactPersons: [
                {
                  id: CONTACT_PERSON.id,
                  firstName: "Ada",
                  lastName: "Lovelace",
                  archived: false,
                  movedAway: false,
                },
                { ...TOM, archived: true, movedAway: false },
              ],
              users: [
                { id: ADA.id, displayName: ADA.displayName, deactivated: false },
                { ...BEN, deactivated: true },
              ],
              happenedAt: "2026-12-03T13:30:00.000Z",
              summary: "Agreed on a pilot.\nSlides: https://example.com/deck?v=2. Next: call back.",
            }),
            interaction({ outcome: "not-reached" }),
          ]),
        ),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Interactions" }));

    const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
    await within(panel).findAllByRole("listitem");
    // Shown in the viewer's local time (the tests view from Berlin).
    expect(headings(panel)).toEqual([
      "Meeting · Ada Lovelace, Tom Meier (archived) (Acme GmbH) → Ada Lovelace, Ben Bauer (no longer has access) · 3 Dec 2026, 14:30",
      "Call · Ada Lovelace → Ada Lovelace (Acme GmbH) · 2 Dec 2026, 10:00 · not reached",
    ]);
    const first = nth(within(panel).getAllByRole("listitem"), 0);
    expect(first.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-03T13:30:00.000Z");
    // The summary is plain text with its links made clickable, without the sentence's full stop.
    const link = within(first).getByRole("link", { name: "https://example.com/deck?v=2" });
    expect(link.getAttribute("href")).toBe("https://example.com/deck?v=2");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(first.querySelector(".summary")?.textContent).toBe(
      "Agreed on a pilot.\nSlides: https://example.com/deck?v=2. Next: call back.",
    );
  });

  it("lists a Contact person's Interactions, at whichever Company each took place", async () => {
    mockApi({
      [`GET /api/contact-persons/${CONTACT_PERSON.id}`]: () => Response.json(CONTACT_PERSON),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/contact-persons/${CONTACT_PERSON.id}/interactions`]: () =>
        Response.json(
          page([
            interaction({ kind: "email" }),
            interaction({ kind: "other", company: GLOBEX, happenedAt: "2026-11-20T08:00:00.000Z" }),
          ]),
        ),
    });
    renderAt(`/contact-persons/${CONTACT_PERSON.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Interactions" }));

    const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
    await within(panel).findAllByRole("listitem");
    expect(headings(panel)).toEqual([
      "Email · Ada Lovelace → Ada Lovelace (Acme GmbH) · 2 Dec 2026, 10:00",
      "Other · Ada Lovelace → Ada Lovelace (Globex) · 20 Nov 2026, 09:00",
    ]);
  });

  /**
   * Stubs the API for logging an Interaction on Acme; the POST answers with `answer`. `overrides`
   * replaces some of the stubs.
   */
  function mockLogging(
    answer: () => Response = () => Response.json(interaction({}), { status: 201 }),
    overrides: Record<string, Handler> = {},
  ) {
    let logged = false;
    mockApi({
      [`GET /api/contact-persons/${CONTACT_PERSON.id}`]: () => Response.json(CONTACT_PERSON),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({
          items: [CONTACT_PERSON, { ...CONTACT_PERSON, ...TOM, email: null }],
          total: 2,
        }),
      "GET /api/users": () =>
        Response.json({
          items: [
            { id: ADA.id, displayName: ADA.displayName, deactivated: false },
            { ...BEN, deactivated: false },
          ],
        }),
      [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
        Response.json(page(logged ? [interaction({})] : [])),
      [`GET /api/contact-persons/${CONTACT_PERSON.id}/interactions`]: () =>
        Response.json(page(logged ? [interaction({})] : [])),
      [`POST /api/companies/${COMPANY.id}/interactions`]: () => {
        const res = answer();
        logged = res.ok;
        return res;
      },
      ...overrides,
    });
  }

  async function openLogDialog(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    await user.click(await screen.findByRole("tab", { name: "Interactions" }));
    await user.click(await screen.findByRole("button", { name: "Log Interaction" }));
    const dialog = screen.getByRole("dialog", { name: "Log Interaction" });
    // The Users come from the API.
    await within(dialog).findByRole("checkbox", { name: "Ben Bauer" });
    return dialog;
  }

  const group = (dialog: HTMLElement, name: string): HTMLElement =>
    within(dialog).getByRole("group", { name });

  it("logs one from a Company page, ticking the signed-in User by default", async () => {
    mockLogging();
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    const dialog = await openLogDialog(user);

    const contactPersons = group(dialog, "Contact persons *");
    const users = group(dialog, "Users who took part *");
    expect(within(contactPersons).getByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
      "checked",
      false,
    );
    expect(within(users).getByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
      "checked",
      true,
    );
    expect(within(users).getByRole("checkbox", { name: "Ben Bauer" })).toHaveProperty(
      "checked",
      false,
    );

    await user.selectOptions(within(dialog).getByLabelText("Kind"), "Meeting");
    await user.selectOptions(within(dialog).getByLabelText("Direction"), "Incoming");
    await user.selectOptions(within(dialog).getByLabelText("Outcome"), "Not reached");
    fireEvent.change(within(dialog).getByLabelText("When *"), {
      target: { value: "2026-12-01T09:30" },
    });
    await user.click(within(contactPersons).getByRole("checkbox", { name: "Tom Meier" }));
    await user.click(within(users).getByRole("checkbox", { name: "Ben Bauer" }));
    const summary = within(dialog).getByRole("textbox", { name: "Summary (optional)" });
    expect(summary.getAttribute("maxlength")).toBe("5000");
    await user.type(summary, "  Nobody came.  ");
    await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      contactPersonIds: [TOM.id],
      userIds: [ADA.id, BEN.id],
      kind: "meeting",
      direction: "incoming",
      outcome: "not-reached",
      // 9:30 in Berlin.
      happenedAt: "2026-12-01T08:30:00.000Z",
      summary: "Nobody came.",
    });
    // The list shows the new Interaction.
    const panel = screen.getByRole("tabpanel", { name: "Interactions" });
    expect(await within(panel).findAllByRole("listitem")).toHaveLength(1);
  });

  it("logs one from a Contact person's page, with them and their Company filled in", async () => {
    mockLogging();
    renderAt(`/contact-persons/${CONTACT_PERSON.id}`);
    const user = userEvent.setup();
    const dialog = await openLogDialog(user);

    expect(within(dialog).getByText("With Acme GmbH")).toBeDefined();
    const contactPersons = group(dialog, "Contact persons *");
    expect(
      await within(contactPersons).findByRole("checkbox", { name: "Ada Lovelace" }),
    ).toHaveProperty("checked", true);
    fireEvent.change(within(dialog).getByLabelText("When *"), {
      target: { value: "2026-12-01T09:30" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));

    await vi.waitFor(() => {
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: `/api/companies/${COMPANY.id}/interactions`,
        body: {
          contactPersonIds: [CONTACT_PERSON.id],
          userIds: [ADA.id],
          kind: "call",
          direction: "outgoing",
          outcome: "reached",
          happenedAt: "2026-12-01T08:30:00.000Z",
        },
      });
    });
  });

  /** 100 Contact persons, as many as the dialog lists at once, none of them Ada Lovelace. */
  const firstHundred = Array.from({ length: 100 }, (_, i) => ({
    ...CONTACT_PERSON,
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    lastName: `Person ${String(i)}`,
  }));

  it("keeps showing the Contact person whose page it was opened from, even if not listed", async () => {
    mockLogging(undefined, {
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: firstHundred, total: 101 }),
    });
    renderAt(`/contact-persons/${CONTACT_PERSON.id}`);
    const user = userEvent.setup();
    const dialog = await openLogDialog(user);
    const contactPersons = group(dialog, "Contact persons *");
    await within(contactPersons).findByRole("checkbox", { name: "Ada Person 99" });
    expect(within(contactPersons).getByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
      "checked",
      true,
    );
    expect(
      within(contactPersons).getByText("Showing 100 of 101. Search to find the others."),
    ).toBeDefined();
    fireEvent.change(within(dialog).getByLabelText("When *"), {
      target: { value: "2026-12-01T09:30" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));

    await vi.waitFor(() => {
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
        contactPersonIds: [CONTACT_PERSON.id],
      });
    });
  });

  it("finds Contact persons beyond those listed, keeping those already ticked", async () => {
    mockLogging(undefined, {
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: (url) =>
        url.searchParams.get("search") === "tom"
          ? Response.json({ items: [{ ...CONTACT_PERSON, ...TOM, email: null }], total: 1 })
          : Response.json({ items: firstHundred, total: 101 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    const dialog = await openLogDialog(user);
    const contactPersons = group(dialog, "Contact persons *");
    await user.click(await within(contactPersons).findByRole("checkbox", { name: "Ada Person 7" }));

    await user.type(
      within(contactPersons).getByRole("searchbox", { name: "Find a Contact person" }),
      "tom",
    );
    await user.click(await within(contactPersons).findByRole("checkbox", { name: "Tom Meier" }));
    // Still ticked, though the search doesn't find them.
    expect(within(contactPersons).queryByRole("checkbox", { name: "Ada Person 0" })).toBeNull();
    expect(within(contactPersons).getByRole("checkbox", { name: "Ada Person 7" })).toHaveProperty(
      "checked",
      true,
    );

    fireEvent.change(within(dialog).getByLabelText("When *"), {
      target: { value: "2026-12-01T09:30" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));
    await vi.waitFor(() => {
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
        contactPersonIds: [firstHundred[7]?.id, TOM.id],
      });
    });
  });

  it("checks in the browser that someone was in it and that it isn't in the future", async () => {
    mockLogging();
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    const dialog = await openLogDialog(user);

    await user.click(
      within(group(dialog, "Users who took part *")).getByRole("checkbox", {
        name: "Ada Lovelace",
      }),
    );
    fireEvent.change(within(dialog).getByLabelText("When *"), {
      target: { value: "2999-01-01T09:30" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));

    expect(within(dialog).getByText("Choose at least one Contact person.")).toBeDefined();
    expect(within(dialog).getByText("Choose at least one User.")).toBeDefined();
    expect(within(dialog).getByLabelText("When *").getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog).getByText("It can't be in the future.")).toBeDefined();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("shows whom the API refused, and keeps the dialog open", async () => {
    const message = "Ben Bauer no longer has access.";
    mockLogging(() => problem("invalid-request", { errors: [{ path: "/userIds/1", message }] }));
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    const dialog = await openLogDialog(user);
    await user.click(
      within(group(dialog, "Contact persons *")).getByRole("checkbox", { name: "Ada Lovelace" }),
    );
    await user.click(
      within(group(dialog, "Users who took part *")).getByRole("checkbox", { name: "Ben Bauer" }),
    );
    fireEvent.change(within(dialog).getByLabelText("When *"), {
      target: { value: "2026-12-01T09:30" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));

    expect(await within(dialog).findByText(message)).toBeDefined();
    expect(screen.getByRole("dialog", { name: "Log Interaction" })).toBe(dialog);
  });

  describe("editing", () => {
    /** Logged by Ada with Ben, who has since lost access, and Tom, since archived. */
    const ours = interaction({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      contactPersons: [
        {
          id: CONTACT_PERSON.id,
          firstName: "Ada",
          lastName: "Lovelace",
          archived: false,
          movedAway: false,
        },
        { ...TOM, archived: true, movedAway: false },
      ],
      users: [
        { id: ADA.id, displayName: ADA.displayName, deactivated: false },
        { ...BEN, deactivated: true },
      ],
      happenedAt: "2026-12-02T09:00:30.000Z",
      summary: "Talked.",
      version: 3,
    });
    const theirs = interaction({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      users: [{ ...BEN, deactivated: false }],
      happenedAt: "2026-12-01T09:00:00.000Z",
    });

    function mockEditing(answer: () => Response = () => Response.json(ours)) {
      mockLogging(undefined, {
        [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
          Response.json(page([ours, theirs])),
        // Tom has been archived, so he isn't listed to choose from.
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        // Ben has lost access, so he isn't offered.
        "GET /api/users": () =>
          Response.json({
            items: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
          }),
        [`PATCH /api/interactions/${ours.id}`]: answer,
      });
    }

    async function items(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement[]> {
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      return within(panel).findAllByRole("listitem");
    }

    it("offers Edit only on the Interactions the signed-in User took part in", async () => {
      mockEditing();
      renderAt(`/companies/${COMPANY.id}`);
      const [mine, others] = await items(userEvent.setup());
      expect(within(mine as HTMLElement).getByRole("button", { name: "Edit" })).toBeDefined();
      expect(within(others as HTMLElement).queryByRole("button", { name: "Edit" })).toBeNull();
    });

    it("edits one, filled in as it is, keeping those archived or without access since", async () => {
      mockEditing();
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      const [mine] = await items(user);
      await user.click(within(mine as HTMLElement).getByRole("button", { name: "Edit" }));
      const dialog = screen.getByRole("dialog", { name: "Edit Interaction" });

      const contactPersons = group(dialog, "Contact persons *");
      const users = group(dialog, "Users who took part *");
      expect(
        await within(contactPersons).findByRole("checkbox", { name: "Tom Meier (archived)" }),
      ).toHaveProperty("checked", true);
      expect(
        within(users).getByRole("checkbox", { name: "Ben Bauer (no longer has access)" }),
      ).toHaveProperty("checked", true);
      expect(within(dialog).getByLabelText("Kind")).toHaveProperty("value", "call");
      expect(within(dialog).getByLabelText("When *")).toHaveProperty("value", "2026-12-02T10:00");
      const summary = within(dialog).getByRole("textbox", { name: "Summary (optional)" });
      expect(summary).toHaveProperty("value", "Talked.");

      await user.selectOptions(within(dialog).getByLabelText("Outcome"), "Not reached");
      await user.clear(summary);
      await user.click(within(dialog).getByRole("button", { name: "Save" }));

      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        version: 3,
        contactPersonIds: [CONTACT_PERSON.id, TOM.id],
        userIds: [ADA.id, BEN.id],
        kind: "call",
        direction: "outgoing",
        outcome: "not-reached",
        // Untouched, so sent as it was, to the second.
        happenedAt: "2026-12-02T09:00:30.000Z",
        // Cleared.
        summary: "",
      });
    });

    it("sends a changed moment, and reports a concurrent edit, keeping the dialog open", async () => {
      const stale = "Someone else changed this record since you loaded it. Reload and try again.";
      mockEditing(() => problem("stale-version", { detail: stale }));
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      const [mine] = await items(user);
      await user.click(within(mine as HTMLElement).getByRole("button", { name: "Edit" }));
      const dialog = screen.getByRole("dialog", { name: "Edit Interaction" });
      fireEvent.change(within(dialog).getByLabelText("When *"), {
        target: { value: "2026-12-01T09:30" },
      });
      await user.click(within(dialog).getByRole("button", { name: "Save" }));

      expect(await within(dialog).findByText(stale)).toBeDefined();
      expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
        happenedAt: "2026-12-01T08:30:00.000Z",
      });
      expect(screen.getByRole("dialog", { name: "Edit Interaction" })).toBe(dialog);
    });

    it("shows an Interaction's History: who changed what, in the words of the form", async () => {
      mockApi({
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/interactions`]: () => Response.json(page([theirs])),
        [`GET /api/interactions/${theirs.id}/history`]: () =>
          Response.json({
            startsAt: "2026-12-01T12:00:00.000Z",
            items: [
              {
                id: crypto.randomUUID(),
                kind: "edited",
                at: "2026-12-07T12:00:00.000Z",
                author: { ...BEN, deactivated: false },
                changes: [
                  { field: "kind", old: "call", new: "meeting" },
                  { field: "outcome", old: "reached", new: "not-reached" },
                  {
                    field: "happenedAt",
                    old: "2026-12-01T09:00:00.000Z",
                    new: "2026-12-01T08:00:00.000Z",
                  },
                  { field: "summary", old: "Talked.", new: null },
                  { field: "contactPersons", old: "Tom Meier", new: null },
                  { field: "users", old: null, new: "Ada Lovelace" },
                  { field: "markedAnswered", old: "false", new: "true" },
                ],
                alongWithCompany: null,
                note: null,
                contactPersons: [],
                cause: null,
              },
            ],
            total: 1,
            companyNames: {},
            causes: { deals: {}, contracts: {} },
          }),
      });
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      const [item] = await items(user);
      const toggle = within(item as HTMLElement).getByRole("button", { name: "History" });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      await user.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");

      const entry = await within(item as HTMLElement).findByRole("table");
      expect(within(item as HTMLElement).getByText("Edited by Ben Bauer")).toBeDefined();
      expect(
        within(entry)
          .getAllByRole("row")
          .map((row) => row.textContent),
      ).toEqual([
        "FieldBeforeAfter",
        "KindCallMeeting",
        "OutcomeReachedNot reached",
        "When1 Dec 2026, 10:001 Dec 2026, 09:00",
        "SummaryTalked.–",
        "Contact personTom Meier–",
        "User–Ada Lovelace",
        "Marked answeredNoYes",
      ]);
    });
  });

  describe("archiving", () => {
    /** Logged by Ben, so Ada, an Admin, didn't take part in it. */
    const logged = interaction({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      users: [{ ...BEN, deactivated: false }],
      version: 4,
    });

    function mockArchiving(handlers: Record<string, Handler> = {}): void {
      mockLogging(undefined, {
        [`GET /api/companies/${COMPANY.id}/interactions`]: () => Response.json(page([logged])),
        [`POST /api/interactions/${logged.id}/archive`]: () => new Response(null, { status: 204 }),
        ...handlers,
      });
    }

    async function item(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      return nth(await within(panel).findAllByRole("listitem"), 0);
    }

    it("offers an Admin Archive on each Interaction, with an optional note and the loaded version", async () => {
      mockArchiving();
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      await user.click(within(await item(user)).getByRole("button", { name: "Archive" }));

      const dialog = screen.getByRole("dialog", { name: "Archive this Interaction?" });
      expect(
        within(dialog).getByText("Visible to everyone in History. Can't be changed later."),
      ).toBeDefined();
      await user.type(
        within(dialog).getByRole("textbox", { name: "Note (optional)" }),
        "Logged against the wrong Company.",
      );
      await user.click(within(dialog).getByRole("button", { name: "Archive" }));

      await vi.waitFor(() => {
        expect(calls.find((c) => c.path.endsWith("/archive"))?.body).toEqual({
          version: 4,
          note: "Logged against the wrong Company.",
        });
      });
      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("reports a concurrent change, keeping the dialog open", async () => {
      mockArchiving({
        [`POST /api/interactions/${logged.id}/archive`]: () =>
          problem("stale-version", {
            detail: "Someone else changed this record since you loaded it. Reload and try again.",
          }),
      });
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      await user.click(within(await item(user)).getByRole("button", { name: "Archive" }));
      const dialog = screen.getByRole("dialog", { name: "Archive this Interaction?" });
      await user.click(within(dialog).getByRole("button", { name: "Archive" }));
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "Someone else changed this record",
      );
    });

    it("offers an Owner who is a Member Archive on their Company's Interactions", async () => {
      mockArchiving({
        "GET /api/auth/me": () =>
          Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
      });
      renderAt(`/companies/${COMPANY.id}`);
      const listed = await item(userEvent.setup());
      expect(within(listed).getByRole("button", { name: "Archive" })).toBeDefined();
    });

    it("hides Archive from a Member who isn't an Owner of its Company", async () => {
      mockArchiving({
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      });
      renderAt(`/companies/${COMPANY.id}`);
      const listed = await item(userEvent.setup());
      expect(within(listed).getByRole("button", { name: "History" })).toBeDefined();
      expect(within(listed).queryByRole("button", { name: "Archive" })).toBeNull();
    });
  });

  describe("Unanswered", () => {
    /** Ada's email, waiting for an answer. */
    const waiting = interaction({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      kind: "email",
      unanswered: true,
      version: 4,
    });
    /** Ben's call that reached nobody: Ada didn't take part. */
    const bens = interaction({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      outcome: "not-reached",
      users: [{ ...BEN, deactivated: false }],
      unanswered: true,
    });
    /** Ada's email, marked answered by hand. */
    const marked = interaction({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      kind: "email",
      markedAnswered: true,
      version: 2,
    });
    /** A reached call: never Unanswered. */
    const reached = interaction({ id: "ffffffff-ffff-4fff-8fff-ffffffffffff" });

    function mockUnanswered(): void {
      mockApi({
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
          Response.json(page([waiting, bens, marked, reached])),
        [`PATCH /api/interactions/${waiting.id}`]: () =>
          Response.json({ ...waiting, unanswered: false, markedAnswered: true, version: 5 }),
        [`PATCH /api/interactions/${marked.id}`]: () =>
          Response.json({ ...marked, unanswered: true, markedAnswered: false, version: 3 }),
      });
    }

    async function listed(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement[]> {
      renderAt(`/companies/${COMPANY.id}`);
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      return within(panel).findAllByRole("listitem");
    }

    it("marks each Unanswered Interaction with a badge", async () => {
      mockUnanswered();
      const [first, second, third, fourth] = await listed(userEvent.setup());
      expect(within(first as HTMLElement).getByText("Unanswered")).toBeDefined();
      expect(within(second as HTMLElement).getByText("Unanswered")).toBeDefined();
      expect(within(third as HTMLElement).queryByText("Unanswered")).toBeNull();
      expect(within(fourth as HTMLElement).queryByText("Unanswered")).toBeNull();
    });

    it("offers Mark answered to the Users who took part, and sends it with the version", async () => {
      mockUnanswered();
      const user = userEvent.setup();
      const [first, second, , fourth] = await listed(user);
      expect(
        within(second as HTMLElement).queryByRole("button", { name: "Mark answered" }),
      ).toBeNull();
      expect(
        within(fourth as HTMLElement).queryByRole("button", { name: "Mark answered" }),
      ).toBeNull();

      await user.click(within(first as HTMLElement).getByRole("button", { name: "Mark answered" }));
      await vi.waitFor(() => {
        expect(calls.find((c) => c.method === "PATCH")).toMatchObject({
          path: `/api/interactions/${waiting.id}`,
          body: { markedAnswered: true, version: 4 },
        });
      });
    });

    it("shows one marked answered as such, and undoes that", async () => {
      mockUnanswered();
      const user = userEvent.setup();
      const [, , third] = await listed(user);
      expect(within(third as HTMLElement).getByText("Marked answered")).toBeDefined();

      await user.click(within(third as HTMLElement).getByRole("button", { name: "Undo" }));
      await vi.waitFor(() => {
        expect(calls.find((c) => c.method === "PATCH")).toMatchObject({
          path: `/api/interactions/${marked.id}`,
          body: { markedAnswered: false, version: 2 },
        });
      });
    });

    it("reports a concurrent change", async () => {
      const stale = "Someone else changed this record since you loaded it. Reload and try again.";
      mockApi({
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/interactions`]: () => Response.json(page([waiting])),
        [`PATCH /api/interactions/${waiting.id}`]: () =>
          problem("stale-version", { detail: stale }),
      });
      const user = userEvent.setup();
      const [first] = await listed(user);
      await user.click(within(first as HTMLElement).getByRole("button", { name: "Mark answered" }));
      expect(await within(first as HTMLElement).findByText(stale)).toBeDefined();
    });
  });
});

describe("Unanswered page", () => {
  const BEN = { id: "77777777-7777-4777-8777-777777777777", displayName: "Ben Bauer" };
  const waiting: Interaction = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    company: { id: COMPANY.id, name: COMPANY.name },
    contactPersons: [
      {
        id: CONTACT_PERSON.id,
        firstName: "Ada",
        lastName: "Lovelace",
        archived: false,
        movedAway: false,
      },
    ],
    users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
    kind: "email",
    direction: "outgoing",
    outcome: "reached",
    happenedAt: "2026-12-02T09:00:00.000Z",
    summary: null,
    unanswered: true,
    markedAnswered: false,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
  };

  beforeEach(() => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/users": () =>
        Response.json({
          items: [
            { id: ADA.id, displayName: ADA.displayName, deactivated: false },
            { ...BEN, deactivated: true },
          ],
        }),
      "GET /api/interactions/unanswered": (url) =>
        url.searchParams.get("userId") === ADA.id
          ? Response.json({ items: [waiting], total: 1 })
          : Response.json({ items: [], total: 0 }),
    });
  });

  it("is in the navigation, and lists the signed-in User's Unanswered Interactions", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Unanswered" }));

    expect(
      await screen.findByRole("heading", { name: "My Unanswered Interactions" }),
    ).toBeDefined();
    const [item] = await screen.findAllByRole("listitem");
    expect(item?.querySelector("h3")?.textContent).toBe(
      "Email · Ada Lovelace → Ada Lovelace (Acme GmbH) · 2 Dec 2026, 10:00",
    );
    expect(within(item as HTMLElement).getByText("Unanswered")).toBeDefined();
    const listCall = calls.find((c) => c.path === "/api/interactions/unanswered");
    expect(new URLSearchParams(listCall?.search).get("userId")).toBe(ADA.id);
    expect(screen.queryByRole("button", { name: "Log Interaction" })).toBeNull();
  });

  it("switches to any User's, and says when nothing is Unanswered", async () => {
    renderAt("/unanswered");
    const user = userEvent.setup();
    const picker = await screen.findByLabelText("User");
    await within(picker).findByRole("option", { name: "Ben Bauer (no longer has access)" });
    await user.selectOptions(picker, "Ben Bauer (no longer has access)");

    expect(
      await screen.findByRole("heading", { name: "Ben Bauer's Unanswered Interactions" }),
    ).toBeDefined();
    expect(await screen.findByText("Nothing is Unanswered.")).toBeDefined();
    expect(
      calls.some(
        (c) =>
          c.path === "/api/interactions/unanswered" &&
          new URLSearchParams(c.search).get("userId") === BEN.id,
      ),
    ).toBe(true);
  });
});

describe("My Interactions", () => {
  const BEN = { id: "77777777-7777-4777-8777-777777777777", displayName: "Ben Bauer" };

  const interaction = (overrides: Partial<Interaction>): Interaction => ({
    id: crypto.randomUUID(),
    company: { id: COMPANY.id, name: COMPANY.name },
    contactPersons: [
      {
        id: CONTACT_PERSON.id,
        firstName: "Ada",
        lastName: "Lovelace",
        archived: false,
        movedAway: false,
      },
    ],
    users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
    kind: "call",
    direction: "outgoing",
    outcome: "reached",
    happenedAt: "2026-12-02T09:00:00.000Z",
    summary: null,
    unanswered: false,
    markedAnswered: false,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
    ...overrides,
  });

  beforeEach(() => {
    mockApi({
      "GET /api/users": (url) =>
        url.searchParams.get("includeDeactivated") === "true"
          ? Response.json({
              items: [
                { id: ADA.id, displayName: ADA.displayName, deactivated: false },
                { ...BEN, deactivated: true },
              ],
            })
          : problem("not-found"),
      [`GET /api/users/${ADA.id}/interactions`]: () =>
        Response.json({ items: [interaction({ kind: "email" })], total: 1 }),
      [`GET /api/users/${BEN.id}/interactions`]: () =>
        Response.json({
          items: [interaction({ kind: "meeting", users: [{ ...BEN, deactivated: true }] })],
          total: 1,
        }),
    });
  });

  it("is in the navigation, and lists the signed-in User's by default", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/users": () =>
        Response.json({
          items: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
        }),
      [`GET /api/users/${ADA.id}/interactions`]: () =>
        Response.json({ items: [interaction({ kind: "email" })], total: 1 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "My Interactions" }));

    expect(await screen.findByRole("heading", { name: "My Interactions" })).toBeDefined();
    const [item] = await screen.findAllByRole("listitem");
    expect(item?.querySelector("h3")?.textContent).toBe(
      "Email · Ada Lovelace → Ada Lovelace (Acme GmbH) · 2 Dec 2026, 10:00",
    );
    // Without a company to log it with, logging is on the Company and Contact person pages.
    expect(screen.queryByRole("button", { name: "Log Interaction" })).toBeNull();
  });

  it("switches to any User's, Deactivated Users marked", async () => {
    renderAt("/interactions");
    const user = userEvent.setup();
    const picker = await screen.findByLabelText("User");
    await within(picker).findByRole("option", { name: "Ben Bauer (no longer has access)" });
    expect(picker).toHaveProperty("value", ADA.id);

    await user.selectOptions(picker, "Ben Bauer (no longer has access)");

    expect(await screen.findByRole("heading", { name: "Ben Bauer's Interactions" })).toBeDefined();
    await vi.waitFor(() => {
      expect(screen.getAllByRole("listitem")[0]?.querySelector("h3")?.textContent).toMatch(
        /^Meeting · Ben Bauer \(no longer has access\)/,
      );
    });
    expect(calls.some((c) => c.path === `/api/users/${BEN.id}/interactions`)).toBe(true);
  });
});

describe("Archived view", () => {
  const ARCHIVED_COMPANY: ArchivedCompany = {
    id: COMPANY.id,
    name: "Acme GmbH",
    city: "Berlin",
    archivedAt: "2026-12-08T09:00:00.000Z",
    contactPersonsAlongWith: 2,
    relationships: ["former-customer", "partner"],
    version: 2,
  };
  const INITECH = { id: "77777777-7777-4777-8777-777777777777", name: "Initech" };
  const ARCHIVED_ADA: ArchivedContactPerson = {
    id: CONTACT_PERSON.id,
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    jobTitle: "Engineer",
    archivedAt: "2026-12-08T09:00:00.000Z",
    archivedAlongWithCompany: false,
    company: { id: COMPANY.id, name: "Acme GmbH", archived: false },
    version: 2,
  };

  function mockArchived(handlers: Record<string, Handler> = {}): void {
    mockApi({
      "GET /api/archived/companies": () => Response.json({ items: [ARCHIVED_COMPANY], total: 1 }),
      "GET /api/archived/contact-persons": () => Response.json({ items: [ARCHIVED_ADA], total: 1 }),
      ...handlers,
    });
  }

  it("is linked for an Admin, and lists archived Companies, searchable", async () => {
    mockArchived();
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Archived" }));

    const row = await screen.findByRole("listitem", { name: "Acme GmbH" });
    expect(row.textContent).toContain("Berlin");
    expect(row.textContent).toContain("2 Contact persons archived along with it");
    expect(row.textContent).toContain("Relationships: Former customer, Partner");

    await user.type(screen.getByRole("searchbox", { name: "Search archived companies" }), "acme");
    await vi.waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.path === "/api/archived/companies" &&
            new URLSearchParams(c.search).get("search") === "acme",
        ),
      ).toBe(true);
    });
  });

  it("shows an archived record's History, so an Admin sees who archived it and why", async () => {
    mockArchived({
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T12:00:00.000Z",
          items: [
            {
              id: crypto.randomUUID(),
              kind: "archived",
              at: "2026-12-08T09:00:00.000Z",
              author: { id: ADA.id, displayName: "Grace Hopper", deactivated: false },
              changes: [],
              alongWithCompany: null,
              note: "Closed down in November.",
              contactPersons: [],
              cause: null,
            },
          ],
          total: 1,
          companyNames: {},
          causes: { deals: {}, contracts: {} },
        }),
    });
    renderAt("/archived");
    const user = userEvent.setup();
    const row = await screen.findByRole("listitem", { name: "Acme GmbH" });
    await user.click(within(row).getByRole("button", { name: "History" }));
    expect(await within(row).findByText("Archived by Grace Hopper")).toBeDefined();
    expect(within(row).getByText("Closed down in November.")).toBeDefined();
  });

  it("restores a Company and those archived along with it, sending the loaded version", async () => {
    mockArchived({
      [`POST /api/companies/${COMPANY.id}/restore`]: () =>
        Response.json({ ...COMPANY, version: 3 }),
    });
    renderAt("/archived");
    const user = userEvent.setup();
    const row = await screen.findByRole("listitem", { name: "Acme GmbH" });
    await user.click(within(row).getByRole("button", { name: "Restore" }));

    const dialog = screen.getByRole("dialog", { name: "Restore Acme GmbH?" });
    expect(dialog.textContent).toContain("2 Contact persons archived along with it");
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));

    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      "Acme GmbH was restored. Open it",
    );
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ version: 2 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("restores with an optional note, warning that everyone can read it", async () => {
    mockArchived({
      [`POST /api/companies/${COMPANY.id}/restore`]: () =>
        Response.json({ ...COMPANY, version: 3 }),
      [`POST /api/contact-persons/${CONTACT_PERSON.id}/restore`]: () =>
        Response.json({ ...CONTACT_PERSON, version: 3 }),
    });
    renderAt("/archived");
    const user = userEvent.setup();
    const company = await screen.findByRole("listitem", { name: "Acme GmbH" });
    await user.click(within(company).getByRole("button", { name: "Restore" }));
    let dialog = screen.getByRole("dialog", { name: "Restore Acme GmbH?" });
    expect(
      within(dialog).getByText("Visible to everyone in History. Can't be changed later."),
    ).toBeDefined();
    await user.type(
      within(dialog).getByRole("textbox", { name: "Note (optional)" }),
      "  Doing business again.  ",
    );
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    await screen.findByRole("status");

    await user.click(screen.getByRole("tab", { name: "Contact persons" }));
    const ada = await screen.findByRole("listitem", { name: "Ada Lovelace" });
    await user.click(within(ada).getByRole("button", { name: "Restore" }));
    dialog = screen.getByRole("dialog", { name: "Restore Ada Lovelace into Acme GmbH?" });
    await user.type(within(dialog).getByRole("textbox", { name: "Note (optional)" }), "Back.");
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));

    await vi.waitFor(() => {
      expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
        { version: 2, note: "Doing business again." },
        { version: 2, note: "Back." },
      ]);
    });
  });

  it("says which active record a restore clashes with, and links to it", async () => {
    const detail =
      'An active company is already called "ACME GmbH". Rename or archive it, then restore this one.';
    mockArchived({
      [`POST /api/companies/${COMPANY.id}/restore`]: () =>
        problem("restore-clash", {
          detail,
          clash: { record: "company", id: INITECH.id, name: "ACME GmbH" },
        }),
    });
    renderAt("/archived");
    const user = userEvent.setup();
    const row = await screen.findByRole("listitem", { name: "Acme GmbH" });
    await user.click(within(row).getByRole("button", { name: "Restore" }));
    const dialog = screen.getByRole("dialog", { name: "Restore Acme GmbH?" });
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));

    expect((await within(dialog).findByRole("alert")).textContent).toContain(detail);
    expect(within(dialog).getByRole("link", { name: "Open ACME GmbH" }).getAttribute("href")).toBe(
      `/companies/${INITECH.id}`,
    );
  });

  it("restores a Contact person into their own active Company", async () => {
    mockArchived({
      [`POST /api/contact-persons/${CONTACT_PERSON.id}/restore`]: () =>
        Response.json({ ...CONTACT_PERSON, version: 3 }),
    });
    renderAt("/archived");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Contact persons" }));
    const row = await screen.findByRole("listitem", { name: "Ada Lovelace" });
    expect(row.textContent).toContain("Acme GmbH");
    await user.click(within(row).getByRole("button", { name: "Restore" }));

    const dialog = screen.getByRole("dialog", { name: "Restore Ada Lovelace into Acme GmbH?" });
    expect(within(dialog).queryByRole("searchbox")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    expect((await screen.findByRole("status")).textContent).toContain("Ada Lovelace was restored");
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ version: 2 });
  });

  it("asks for an active Company when theirs is archived", async () => {
    mockArchived({
      "GET /api/archived/contact-persons": () =>
        Response.json({
          items: [
            {
              ...ARCHIVED_ADA,
              archivedAlongWithCompany: true,
              company: { ...ARCHIVED_ADA.company, archived: true },
            },
          ],
          total: 1,
        }),
      "GET /api/companies": () => Response.json({ items: [{ ...COMPANY, ...INITECH }], total: 1 }),
      [`POST /api/contact-persons/${CONTACT_PERSON.id}/restore`]: () =>
        Response.json({ ...CONTACT_PERSON, companyId: INITECH.id, version: 3 }),
    });
    renderAt("/archived");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Contact persons" }));
    const row = await screen.findByRole("listitem", { name: "Ada Lovelace" });
    expect(row.textContent).toContain("archived along with Acme GmbH");
    await user.click(within(row).getByRole("button", { name: "Restore" }));

    const dialog = screen.getByRole("dialog", { name: "Restore Ada Lovelace" });
    expect(dialog.textContent).toContain("Acme GmbH is archived");
    // Nothing to restore into yet.
    expect(within(dialog).queryByRole("button", { name: /^Restore/ })).toBeNull();
    await user.type(within(dialog).getByRole("searchbox", { name: "Restore into company" }), "ini");
    await user.click(await within(dialog).findByRole("button", { name: "Initech" }));
    await user.click(within(dialog).getByRole("button", { name: "Restore into Initech" }));

    expect((await screen.findByRole("status")).textContent).toContain("Ada Lovelace was restored");
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      version: 2,
      companyId: INITECH.id,
    });
  });

  describe("Interactions", () => {
    const ARCHIVED_CALL: ArchivedInteraction = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      company: { id: COMPANY.id, name: "Acme GmbH", archived: false },
      contactPersons: [
        {
          id: CONTACT_PERSON.id,
          firstName: "Ada",
          lastName: "Lovelace",
          archived: false,
          movedAway: false,
        },
      ],
      users: [{ id: ADA.id, displayName: "Ben Bauer", deactivated: false }],
      kind: "call",
      direction: "outgoing",
      outcome: "not-reached",
      happenedAt: "2026-12-02T09:00:00.000Z",
      summary: null,
      unanswered: false,
      markedAnswered: false,
      createdAt: "2026-12-02T09:05:00.000Z",
      updatedAt: "2026-12-08T09:00:00.000Z",
      version: 2,
      archivedAt: "2026-12-08T09:00:00.000Z",
      archivedAlongWithCompany: false,
    };

    async function archivedInteraction(
      user: ReturnType<typeof userEvent.setup>,
    ): Promise<HTMLElement> {
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      return nth(await within(panel).findAllByRole("listitem"), 0);
    }

    it("lists archived Interactions with their History, and restores one with a note", async () => {
      mockArchived({
        "GET /api/archived/interactions": () => Response.json({ items: [ARCHIVED_CALL], total: 1 }),
        [`GET /api/interactions/${ARCHIVED_CALL.id}/history`]: () =>
          Response.json({
            startsAt: "2026-12-01T12:00:00.000Z",
            items: [
              {
                id: crypto.randomUUID(),
                kind: "archived",
                at: "2026-12-08T09:00:00.000Z",
                author: { id: ADA.id, displayName: "Grace Hopper", deactivated: false },
                changes: [],
                alongWithCompany: null,
                note: "Logged against the wrong Company.",
                contactPersons: [],
                cause: null,
              },
            ],
            total: 1,
            companyNames: {},
            causes: { deals: {}, contracts: {} },
          }),
        // The API answers with the Interaction; the client ignores what it doesn't know.
        [`POST /api/interactions/${ARCHIVED_CALL.id}/restore`]: () =>
          Response.json({ ...ARCHIVED_CALL, version: 3 }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedInteraction(user);
      // Its heading, as everywhere else, and when it was archived.
      expect(row.textContent).toContain(
        "Call · Ben Bauer → Ada Lovelace (Acme GmbH) · 2 Dec 2026, 10:00 · not reached",
      );
      expect(row.textContent).toContain("archived 8 Dec 2026, 10:00");

      await user.click(within(row).getByRole("button", { name: "History" }));
      expect(await within(row).findByText("Archived by Grace Hopper")).toBeDefined();
      expect(within(row).getByText("Logged against the wrong Company.")).toBeDefined();

      await user.click(within(row).getByRole("button", { name: "Restore" }));
      const dialog = screen.getByRole("dialog", { name: "Restore this Interaction?" });
      expect(
        within(dialog).getByText("Visible to everyone in History. Can't be changed later."),
      ).toBeDefined();
      await user.type(within(dialog).getByRole("textbox", { name: "Note (optional)" }), "Right.");
      await user.click(within(dialog).getByRole("button", { name: "Restore" }));

      expect((await screen.findByRole("status")).textContent).toContain(
        "The Interaction was restored",
      );
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({ version: 2, note: "Right." });
    });

    it("loads more archived Interactions on request, so every one can be restored", async () => {
      const all = Array.from({ length: 3 }, (_, i) => ({
        ...ARCHIVED_CALL,
        id: crypto.randomUUID(),
        summary: `Call ${String(i)}`,
      }));
      mockArchived({
        "GET /api/archived/interactions": (url) => {
          const offset = Number(url.searchParams.get("offset") ?? "0");
          // Pages of two, as if the page size were two.
          return Response.json({ items: all.slice(offset, offset + 2), total: all.length });
        },
      });
      renderAt("/archived");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      expect(await within(panel).findAllByRole("listitem")).toHaveLength(2);

      await user.click(within(panel).getByRole("button", { name: "Show more" }));
      await vi.waitFor(() => {
        expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
      });
      expect(
        calls
          .filter((c) => c.path === "/api/archived/interactions")
          .map((c) => new URLSearchParams(c.search).get("offset")),
      ).toEqual(["0", "2"]);
      expect(within(panel).queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("sends an Admin to restore the Company first while it is archived", async () => {
      mockArchived({
        "GET /api/archived/interactions": () =>
          Response.json({
            items: [
              {
                ...ARCHIVED_CALL,
                company: { ...ARCHIVED_CALL.company, archived: true },
                archivedAlongWithCompany: true,
              },
            ],
            total: 1,
          }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedInteraction(user);
      expect(row.textContent).toContain("archived along with Acme GmbH");
      await user.click(within(row).getByRole("button", { name: "Restore" }));

      const dialog = screen.getByRole("dialog", { name: "Restore this Interaction" });
      expect(dialog.textContent).toContain(
        "Acme GmbH is archived. Restore Acme GmbH first: the Interactions archived along with it come back with it.",
      );
      expect(within(dialog).queryByRole("button", { name: "Restore" })).toBeNull();
    });
  });

  describe("Follow-ups", () => {
    const ARCHIVED_FOLLOW_UP: ArchivedFollowUp = {
      id: "abababab-abab-4bab-8bab-abababababab",
      company: { id: COMPANY.id, name: "Acme GmbH", archived: false },
      contactPersons: [],
      users: [{ id: ADA.id, displayName: "Ada Lovelace", deactivated: false }],
      description: "Send the contract",
      dueDate: "2026-12-10",
      interaction: null,
      createdBy: { id: ADA.id, displayName: "Ada Lovelace", deactivated: false },
      done: null,
      createdAt: "2026-12-02T09:05:00.000Z",
      updatedAt: "2026-12-08T09:00:00.000Z",
      version: 2,
      archivedAt: "2026-12-08T09:00:00.000Z",
      archivedAlongWithCompany: false,
    };

    async function archivedFollowUp(
      user: ReturnType<typeof userEvent.setup>,
    ): Promise<HTMLElement> {
      await user.click(await screen.findByRole("tab", { name: "Follow-ups" }));
      const panel = await screen.findByRole("tabpanel", { name: "Follow-ups" });
      return nth(await within(panel).findAllByRole("listitem"), 0);
    }

    it("lists archived Follow-ups with their History, and restores one with a note", async () => {
      mockArchived({
        "GET /api/archived/follow-ups": () =>
          Response.json({ items: [ARCHIVED_FOLLOW_UP], total: 1 }),
        [`GET /api/follow-ups/${ARCHIVED_FOLLOW_UP.id}/history`]: () =>
          Response.json({
            startsAt: "2026-12-01T12:00:00.000Z",
            items: [
              {
                id: crypto.randomUUID(),
                kind: "archived",
                at: "2026-12-08T09:00:00.000Z",
                author: { id: ADA.id, displayName: "Grace Hopper", deactivated: false },
                changes: [],
                alongWithCompany: null,
                note: "Planned by mistake.",
                contactPersons: [],
                cause: null,
              },
            ],
            total: 1,
            companyNames: {},
            causes: { deals: {}, contracts: {} },
          }),
        [`POST /api/follow-ups/${ARCHIVED_FOLLOW_UP.id}/restore`]: () =>
          Response.json({ ...ARCHIVED_FOLLOW_UP, version: 3 }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedFollowUp(user);
      expect(row.textContent).toContain("Send the contract");
      expect(row.textContent).toContain("Due 10 Dec 2026 · Ada Lovelace → Acme GmbH");
      expect(row.textContent).toContain("archived 8 Dec 2026, 10:00");

      await user.click(within(row).getByRole("button", { name: "History" }));
      expect(await within(row).findByText("Archived by Grace Hopper")).toBeDefined();
      expect(within(row).getByText("Planned by mistake.")).toBeDefined();

      await user.click(within(row).getByRole("button", { name: "Restore" }));
      const dialog = screen.getByRole("dialog", { name: "Restore this Follow-up?" });
      await user.type(within(dialog).getByRole("textbox", { name: "Note (optional)" }), "Needed.");
      await user.click(within(dialog).getByRole("button", { name: "Restore" }));

      expect((await screen.findByRole("status")).textContent).toContain(
        "The Follow-up was restored",
      );
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: `/api/follow-ups/${ARCHIVED_FOLLOW_UP.id}/restore`,
        body: { version: 2, note: "Needed." },
      });
    });

    it("shows which went along with their Company, and sends to restore that first", async () => {
      mockArchived({
        "GET /api/archived/follow-ups": () =>
          Response.json({
            items: [
              {
                ...ARCHIVED_FOLLOW_UP,
                company: { ...ARCHIVED_FOLLOW_UP.company, archived: true },
                archivedAlongWithCompany: true,
              },
            ],
            total: 1,
          }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedFollowUp(user);
      expect(row.textContent).toContain("archived along with Acme GmbH");
      await user.click(within(row).getByRole("button", { name: "Restore" }));

      const dialog = screen.getByRole("dialog", { name: "Restore this Follow-up" });
      expect(dialog.textContent).toContain(
        "Acme GmbH is archived. Restore Acme GmbH first: the Follow-ups archived along with it come back with it.",
      );
      expect(within(dialog).queryByRole("button", { name: "Restore" })).toBeNull();
    });
  });

  describe("Deals and Contracts", () => {
    const ada = { id: ADA.id, displayName: "Ada Lovelace", deactivated: false };
    const ARCHIVED_DEAL: ArchivedDeal = {
      id: "acacacac-acac-4cac-8cac-acacacacacac",
      company: { id: COMPANY.id, name: "Acme GmbH", archived: false },
      title: "Licences for 2027",
      users: [ada],
      expectedCloseDate: "2027-01-31",
      state: "lost",
      stage: null,
      lines: [],
      discount: null,
      currency: "EUR",
      subtotal: 99_800,
      discountAmount: 0,
      total: 99_800,
      decided: { by: ada, at: "2026-12-07T09:00:00.000Z" },
      createdBy: ada,
      createdAt: "2026-12-02T09:05:00.000Z",
      updatedAt: "2026-12-08T09:00:00.000Z",
      version: 3,
      archivedAt: "2026-12-08T09:00:00.000Z",
      archivedAlongWithCompany: false,
    };
    const ARCHIVED_CONTRACT: ArchivedContract = {
      id: "adadadad-adad-4dad-8dad-adadadadadad",
      company: { id: COMPANY.id, name: "Acme GmbH", archived: false },
      kind: "sales",
      term: "ongoing",
      startDate: "2025-03-01",
      endDate: null,
      runsUntil: null,
      running: true,
      deal: null,
      lines: [],
      discount: null,
      currency: "EUR",
      subtotal: 99_800,
      discountAmount: 0,
      total: 99_800,
      createdBy: ada,
      createdAt: "2026-12-02T09:05:00.000Z",
      updatedAt: "2026-12-08T09:00:00.000Z",
      version: 2,
      archivedAt: "2026-12-08T09:00:00.000Z",
      archivedAlongWithCompany: false,
    };

    async function archivedIn(
      tab: string,
      user: ReturnType<typeof userEvent.setup>,
    ): Promise<HTMLElement> {
      await user.click(await screen.findByRole("tab", { name: tab }));
      const panel = await screen.findByRole("tabpanel", { name: tab });
      return nth(await within(panel).findAllByRole("listitem"), 0);
    }

    it("lists archived Deals and restores one with a note", async () => {
      mockArchived({
        "GET /api/archived/deals": () => Response.json({ items: [ARCHIVED_DEAL], total: 1 }),
        [`POST /api/deals/${ARCHIVED_DEAL.id}/restore`]: () =>
          Response.json({ ...ARCHIVED_DEAL, version: 4 }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedIn("Deals", user);
      expect(row.textContent).toContain("Licences for 2027");
      expect(row.textContent).toContain("Lost by Ada Lovelace on 7 Dec 2026 · Acme GmbH · €998.00");
      expect(row.textContent).toContain("archived 8 Dec 2026, 10:00");

      await user.click(within(row).getByRole("button", { name: "Restore" }));
      const dialog = screen.getByRole("dialog", { name: "Restore this Deal?" });
      await user.type(within(dialog).getByRole("textbox", { name: "Note (optional)" }), "Real.");
      await user.click(within(dialog).getByRole("button", { name: "Restore" }));

      expect((await screen.findByRole("status")).textContent).toContain("The Deal was restored");
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: `/api/deals/${ARCHIVED_DEAL.id}/restore`,
        body: { version: 3, note: "Real." },
      });
    });

    it("lists archived Contracts and restores one", async () => {
      mockArchived({
        "GET /api/archived/contracts": () =>
          Response.json({ items: [ARCHIVED_CONTRACT], total: 1 }),
        [`POST /api/contracts/${ARCHIVED_CONTRACT.id}/restore`]: () =>
          Response.json({ ...ARCHIVED_CONTRACT, version: 3 }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedIn("Contracts", user);
      expect(row.textContent).toContain("Ongoing sales Contract from 1 Mar 2025");
      expect(row.textContent).toContain("Acme GmbH · €998.00");

      await user.click(within(row).getByRole("button", { name: "Restore" }));
      const dialog = screen.getByRole("dialog", { name: "Restore this Contract?" });
      await user.click(within(dialog).getByRole("button", { name: "Restore" }));

      expect((await screen.findByRole("status")).textContent).toContain(
        "The Contract was restored",
      );
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: `/api/contracts/${ARCHIVED_CONTRACT.id}/restore`,
        body: { version: 2 },
      });
    });

    it("lists archived supplier and partnership Contracts too, a partnership one without a total", async () => {
      const partnershipContract: ArchivedContract = {
        id: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
        company: { id: COMPANY.id, name: "Acme GmbH", archived: false },
        kind: "partnership",
        startDate: "2026-02-01",
        endDate: null,
        running: true,
        about: "Fairs",
        accomplishes: "Leads",
        createdBy: ada,
        createdAt: "2026-12-02T09:05:00.000Z",
        updatedAt: "2026-12-08T10:00:00.000Z",
        version: 2,
        archivedAt: "2026-12-08T10:00:00.000Z",
        archivedAlongWithCompany: false,
      };
      const supplierContract: ArchivedContract = {
        ...ARCHIVED_CONTRACT,
        id: "afafafaf-afaf-4faf-8faf-afafafafafaf",
        kind: "supplier",
        lines: [],
        total: 4_500,
      };
      mockArchived({
        "GET /api/archived/contracts": () =>
          Response.json({ items: [partnershipContract, supplierContract], total: 2 }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "Contracts" }));
      const panel = await screen.findByRole("tabpanel", { name: "Contracts" });
      const [partnershipRow, supplierRow] = await within(panel).findAllByRole("listitem");

      expect(partnershipRow?.textContent).toContain("Partnership Contract from 1 Feb 2026");
      expect(partnershipRow?.textContent).not.toContain("€");
      expect(supplierRow?.textContent).toContain("Ongoing supplier Contract from 1 Mar 2025");
      expect(supplierRow?.textContent).toContain("Acme GmbH · €45.00");
    });

    it("sends a Deal archived along with its Company to restore that first", async () => {
      mockArchived({
        "GET /api/archived/deals": () =>
          Response.json({
            items: [
              {
                ...ARCHIVED_DEAL,
                company: { ...ARCHIVED_DEAL.company, archived: true },
                archivedAlongWithCompany: true,
              },
            ],
            total: 1,
          }),
      });
      renderAt("/archived");
      const user = userEvent.setup();
      const row = await archivedIn("Deals", user);
      expect(row.textContent).toContain("archived along with Acme GmbH");
      await user.click(within(row).getByRole("button", { name: "Restore" }));

      const dialog = screen.getByRole("dialog", { name: "Restore this Deal" });
      expect(dialog.textContent).toContain(
        "Acme GmbH is archived. Restore Acme GmbH first: the Deals archived along with it come back with it.",
      );
      expect(within(dialog).queryByRole("button", { name: "Restore" })).toBeNull();
    });
  });

  it("is linked for a Member who owns a Company, even an archived one, with Restore buttons", async () => {
    mockArchived({
      "GET /api/auth/me": () =>
        Response.json(session({ ...ADA, role: "member" }, 3600, [ARCHIVED_COMPANY.id])),
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Archived" }));
    const row = await screen.findByRole("listitem", { name: "Acme GmbH" });
    expect(within(row).getByRole("button", { name: "Restore" })).toBeDefined();
  });

  it("shows a Member who owns no Company neither the Archived view nor Restore buttons", async () => {
    mockArchived({
      "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
    });
    renderAt("/");
    await screen.findByRole("link", { name: "Acme GmbH" });
    expect(screen.queryByRole("link", { name: "Archived" })).toBeNull();

    cleanup();
    renderAt("/archived");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Only an Admin or an Owner/);
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(calls.some((c) => c.path.startsWith("/api/archived"))).toBe(false);
  });
});

describe("Admin settings", () => {
  const LICENCE: Product = {
    id: "77777777-7777-4777-8777-777777777771",
    name: "Licence",
    price: 49_900,
    retired: false,
    version: 1,
  };
  const OLD_PLAN: Product = {
    id: "77777777-7777-4777-8777-777777777772",
    name: "Old plan",
    price: 1_000,
    retired: true,
    version: 3,
  };
  const STAGES: Stage[] = [
    { id: "88888888-8888-4888-8888-888888888881", name: "Qualified", position: 1, version: 1 },
    { id: "88888888-8888-4888-8888-888888888882", name: "Proposal", position: 2, version: 1 },
    { id: "88888888-8888-4888-8888-888888888883", name: "Negotiation", position: 3, version: 1 },
  ];

  const SUPPLIES: Supply[] = [
    {
      id: "99999999-9999-4999-8999-999999999991",
      name: "A4 paper",
      otherNames: [],
      unit: "box",
      version: 1,
    },
    {
      id: "99999999-9999-4999-8999-999999999992",
      name: "Printer paper",
      otherNames: ["Copy paper", "Paper"],
      unit: "box",
      version: 4,
    },
  ];
  const [A4, PAPER] = SUPPLIES as [Supply, Supply];

  function mockCatalogue(handlers: Record<string, Handler> = {}): void {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/products": (url) =>
        Response.json({
          currency: "EUR",
          items:
            url.searchParams.get("includeRetired") === "true" ? [LICENCE, OLD_PLAN] : [LICENCE],
        }),
      "GET /api/stages": () => Response.json({ items: STAGES }),
      "GET /api/settings/one-time-period": () => Response.json({ months: 12 }),
      "GET /api/supplies": () => Response.json({ items: SUPPLIES, total: SUPPLIES.length }),
      ...handlers,
    });
  }

  const sent = (method: string, path: string) =>
    calls.find((c) => c.method === method && c.path === path)?.body;

  it("is linked for Admins, with the Products, the Stages in order and the period", async () => {
    mockCatalogue();
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Admin settings" }));

    expect(await screen.findByRole("heading", { name: "Admin settings" })).toBeDefined();
    const products = screen.getByRole("region", { name: "Products" });
    const licence = (await within(products).findByText("Licence")).closest("tr");
    expect(within(licence as HTMLElement).getByText("€499.00")).toBeDefined();
    expect(within(products).queryByText("Old plan")).toBeNull();

    await user.click(within(products).getByRole("checkbox", { name: "Show retired" }));
    const old = (await within(products).findByText("Old plan")).closest("tr");
    expect(within(old as HTMLElement).getByText("Retired")).toBeDefined();
    expect(within(old as HTMLElement).queryByRole("button", { name: "Retire" })).toBeNull();

    const stages = screen.getByRole("region", { name: "Stages" });
    expect(
      within(stages)
        .getAllByRole("listitem")
        .map((item) => within(item).getByText(/^(Qualified|Proposal|Negotiation)$/).textContent),
    ).toEqual(["Qualified", "Proposal", "Negotiation"]);
    expect(screen.getByLabelText<HTMLInputElement>("One-time period (months)").value).toBe("12");
  });

  it("adds a Product, sending its price in the currency's minor unit", async () => {
    mockCatalogue({
      "POST /api/products": () =>
        Response.json({ ...LICENCE, id: OLD_PLAN.id, name: "Support plan" }, { status: 201 }),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    const products = await screen.findByRole("region", { name: "Products" });
    await user.type(await within(products).findByLabelText("Name *"), "Support plan");
    await user.type(within(products).getByLabelText("Price (EUR) *"), "120.5");
    await user.click(within(products).getByRole("button", { name: "Add product" }));

    await vi.waitFor(() => {
      expect(sent("POST", "/api/products")).toEqual({ name: "Support plan", price: 12_050 });
    });
  });

  it("refuses a price with more decimals than the currency has, before sending it", async () => {
    mockCatalogue();
    renderAt("/admin");
    const user = userEvent.setup();
    const products = await screen.findByRole("region", { name: "Products" });
    await user.type(await within(products).findByLabelText("Name *"), "Support plan");
    await user.type(within(products).getByLabelText("Price (EUR) *"), "1.234");
    await user.click(within(products).getByRole("button", { name: "Add product" }));

    expect(within(products).getByLabelText("Price (EUR) *").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("marks a Product's name as taken when the API says it is", async () => {
    const taken = "An active Product with this name already exists.";
    mockCatalogue({
      "POST /api/products": () =>
        problem("duplicate", { detail: taken, errors: [{ path: "/name", message: taken }] }),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    const products = await screen.findByRole("region", { name: "Products" });
    await user.type(await within(products).findByLabelText("Name *"), "licence");
    await user.type(within(products).getByLabelText("Price (EUR) *"), "10");
    await user.click(within(products).getByRole("button", { name: "Add product" }));

    expect(await within(products).findByText(taken)).toBeDefined();
  });

  it("renames, reprices and retires a Product with the version it was loaded at", async () => {
    mockCatalogue({
      [`PATCH /api/products/${LICENCE.id}`]: () => Response.json({ ...LICENCE, version: 2 }),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    const products = await screen.findByRole("region", { name: "Products" });
    const row = (await within(products).findByText("Licence")).closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Edit" }));
    const name = within(row).getByLabelText("Name of Licence");
    await user.clear(name);
    await user.type(name, "Licence (yearly)");
    const price = within(row).getByLabelText("Price of Licence (EUR)");
    await user.clear(price);
    await user.type(price, "599");
    await user.click(within(row).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => {
      expect(sent("PATCH", `/api/products/${LICENCE.id}`)).toEqual({
        version: 1,
        name: "Licence (yearly)",
        price: 59_900,
      });
    });

    calls = [];
    const again = (await within(products).findByText("Licence")).closest("tr") as HTMLElement;
    await user.click(within(again).getByRole("button", { name: "Retire" }));
    await vi.waitFor(() => {
      expect(sent("PATCH", `/api/products/${LICENCE.id}`)).toEqual({ version: 1, retired: true });
    });
  });

  it("adds, renames, moves and removes Stages", async () => {
    const [qualified, , negotiation] = STAGES;
    if (qualified === undefined || negotiation === undefined) throw new Error("No Stages");
    mockCatalogue({
      "POST /api/stages": () =>
        Response.json({ ...qualified, name: "Contract sent", position: 4 }, { status: 201 }),
      [`PATCH /api/stages/${qualified.id}`]: () => Response.json({ ...qualified, version: 2 }),
      [`DELETE /api/stages/${negotiation.id}`]: () =>
        problem("cannot-remove-stage", {
          detail: "Open Deals stand in Negotiation. Move them to another Stage first.",
        }),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    const stages = await screen.findByRole("region", { name: "Stages" });
    await within(stages).findByText("Qualified");

    await user.type(within(stages).getByLabelText("New Stage"), "Contract sent");
    await user.click(within(stages).getByRole("button", { name: "Add stage" }));
    await vi.waitFor(() => {
      expect(sent("POST", "/api/stages")).toEqual({ name: "Contract sent" });
    });

    expect(within(stages).getByRole("button", { name: "Move Qualified up" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(within(stages).getByRole("button", { name: "Move Qualified down" }));
    await vi.waitFor(() => {
      expect(sent("PATCH", `/api/stages/${qualified.id}`)).toEqual({ version: 1, position: 2 });
    });

    calls = [];
    await user.click(within(stages).getByRole("button", { name: "Rename Qualified" }));
    const name = within(stages).getByLabelText("Name of Qualified");
    await user.clear(name);
    await user.type(name, "Lead");
    await user.click(within(stages).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => {
      expect(sent("PATCH", `/api/stages/${qualified.id}`)).toEqual({ version: 1, name: "Lead" });
    });

    await user.click(within(stages).getByRole("button", { name: "Remove Negotiation" }));
    expect((await within(stages).findByRole("alert")).textContent).toBe(
      "Open Deals stand in Negotiation. Move them to another Stage first.",
    );
  });

  it("offers no Remove for the only Stage", async () => {
    mockCatalogue({ "GET /api/stages": () => Response.json({ items: STAGES.slice(0, 1) }) });
    renderAt("/admin");
    const stages = await screen.findByRole("region", { name: "Stages" });
    await within(stages).findByText("Qualified");
    expect(within(stages).queryByRole("button", { name: "Remove Qualified" })).toBeNull();
  });

  it("sets the one-time period, checked in the browser first", async () => {
    mockCatalogue({ "PUT /api/settings/one-time-period": () => Response.json({ months: 24 }) });
    renderAt("/admin");
    const user = userEvent.setup();
    const months = await screen.findByLabelText("One-time period (months)");
    await vi.waitFor(() => {
      expect((months as HTMLInputElement).value).toBe("12");
    });
    await user.clear(months);
    await user.type(months, "121");
    await user.click(screen.getByRole("button", { name: "Save period" }));
    expect(months.getAttribute("aria-invalid")).toBe("true");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    await user.clear(months);
    await user.type(months, "24");
    await user.click(screen.getByRole("button", { name: "Save period" }));
    await vi.waitFor(() => {
      expect(sent("PUT", "/api/settings/one-time-period")).toEqual({ months: 24 });
    });
  });

  it("finds Supplies by any name, each linked to its page", async () => {
    mockCatalogue();
    renderAt("/admin");
    const user = userEvent.setup();
    const supplies = await screen.findByRole("region", { name: "Supplies" });
    const paper = (await within(supplies).findByRole("link", { name: "Printer paper" })).closest(
      "tr",
    );
    expect(paper?.textContent).toContain("Copy paper");
    expect(paper?.textContent).toContain("box");
    expect(within(supplies).getByRole("link", { name: "Printer paper" }).getAttribute("href")).toBe(
      `/supplies/${PAPER.id}`,
    );

    await user.type(within(supplies).getByLabelText("Find a Supply"), "copy");
    await vi.waitFor(() => {
      expect(
        calls.some((c) => c.path === "/api/supplies" && c.search.includes("search=copy")),
      ).toBe(true);
    });
  });

  it("renames a Supply and changes its unit, sending only what changed", async () => {
    mockCatalogue({
      [`PATCH /api/supplies/${PAPER.id}`]: () =>
        Response.json({ ...PAPER, name: "Copy paper A4", unit: "ream", version: 5 }),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    const supplies = await screen.findByRole("region", { name: "Supplies" });
    await user.click(await within(supplies).findByRole("button", { name: "Edit Printer paper" }));
    const name = within(supplies).getByLabelText("Name of Printer paper");
    await user.clear(name);
    await user.type(name, "Copy paper A4");
    const unit = within(supplies).getByLabelText("Unit of Printer paper");
    await user.clear(unit);
    await user.type(unit, "ream");
    await user.click(within(supplies).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      expect(sent("PATCH", `/api/supplies/${PAPER.id}`)).toEqual({
        version: 4,
        name: "Copy paper A4",
        unit: "ream",
      });
    });
  });

  it("removes another name of a Supply", async () => {
    mockCatalogue({
      [`PATCH /api/supplies/${PAPER.id}`]: () =>
        Response.json({ ...PAPER, otherNames: ["Paper"], version: 5 }),
    });
    renderAt("/admin");
    const user = userEvent.setup();
    const supplies = await screen.findByRole("region", { name: "Supplies" });
    await user.click(
      await within(supplies).findByRole("button", { name: "Remove Copy paper from Printer paper" }),
    );
    await vi.waitFor(() => {
      expect(sent("PATCH", `/api/supplies/${PAPER.id}`)).toEqual({
        version: 4,
        removeNames: ["Copy paper"],
      });
    });
  });

  it("merges another Supply into one, and says why when a Contract lists both", async () => {
    let answer: Response = problem("supplies-on-one-contract", {
      detail: "A Contract with Acme GmbH lists both Supplies. Remove one of its lines first.",
    });
    mockCatalogue({ [`POST /api/supplies/${PAPER.id}/merge`]: () => answer });
    renderAt("/admin");
    const user = userEvent.setup();
    const supplies = await screen.findByRole("region", { name: "Supplies" });
    await user.click(
      await within(supplies).findByRole("button", { name: "Merge another into Printer paper" }),
    );
    const merging = within(supplies).getByRole("form", { name: "Merge into Printer paper" });
    // Only the others are offered.
    expect(
      within(merging)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Choose a Supply", "A4 paper"]);
    await user.selectOptions(within(merging).getByLabelText("Supply to merge"), "A4 paper");
    await user.click(within(merging).getByRole("button", { name: "Merge" }));

    expect((await within(merging).findByRole("alert")).textContent).toBe(
      "A Contract with Acme GmbH lists both Supplies. Remove one of its lines first.",
    );
    expect(sent("POST", `/api/supplies/${PAPER.id}/merge`)).toEqual({
      version: 4,
      supplyId: A4.id,
    });

    answer = Response.json({ ...PAPER, otherNames: ["A4 paper", "Copy paper", "Paper"] });
    calls = [];
    await user.click(within(merging).getByRole("button", { name: "Merge" }));
    await vi.waitFor(() => {
      expect(within(supplies).queryByRole("form", { name: "Merge into Printer paper" })).toBeNull();
    });
    // The list is asked again.
    expect(calls.some((c) => c.method === "GET" && c.path === "/api/supplies")).toBe(true);
  });

  it("is hidden from Members, and refuses them without asking the API", async () => {
    mockCatalogue({
      "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      "GET /api/companies": () => Response.json({ items: [COMPANY], total: 1 }),
    });
    renderAt("/");
    await screen.findByRole("link", { name: "Acme GmbH" });
    expect(screen.queryByRole("link", { name: "Admin settings" })).toBeNull();

    cleanup();
    renderAt("/admin");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only an Admin can change these settings.",
    );
    expect(screen.queryByRole("region", { name: "Products" })).toBeNull();
    expect(
      calls.some((c) =>
        ["/api/products", "/api/stages", "/api/settings/one-time-period", "/api/supplies"].includes(
          c.path,
        ),
      ),
    ).toBe(false);
  });
});

describe("Supply page", () => {
  const PAPER: Supply = {
    id: "99999999-9999-4999-8999-999999999992",
    name: "Printer paper",
    otherNames: ["A4 paper", "Copy paper"],
    unit: "box",
    version: 4,
  };
  const GLOBEX = "55555555-5555-4555-8555-555555555551";
  const INITECH = "55555555-5555-4555-8555-555555555552";
  const line = ({
    running,
    ...overrides
  }: Omit<Partial<SupplyLineItem>, "contract"> & {
    running: boolean;
    supplier: SupplyLineItem["supplier"];
  }): SupplyLineItem => ({
    contract: {
      id: crypto.randomUUID(),
      term: "ongoing",
      startDate: "2026-01-01",
      endDate: null,
      runsUntil: null,
      running,
    },
    quantity: 10,
    price: 450,
    amount: 4_500,
    ...overrides,
  });
  const lines: SupplyLinePage = {
    supply: PAPER,
    currency: "EUR",
    items: [
      line({
        running: true,
        supplier: { id: GLOBEX, name: "Globex" },
        quantity: 2.5,
        price: 420,
        amount: 1_050,
      }),
      line({
        running: false,
        supplier: { id: INITECH, name: "Initech" },
        price: 300,
        amount: 3_000,
      }),
    ],
    total: 2,
  };
  const history: HistoryPage = {
    startsAt: "2026-12-01T12:00:00.000Z",
    items: [
      {
        id: crypto.randomUUID(),
        kind: "edited",
        at: "2026-12-07T12:00:00.000Z",
        author: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
        changes: [
          { field: "merged", old: null, new: "A4 paper" },
          { field: "otherNames", old: null, new: "A4 paper" },
          { field: "unit", old: "ream", new: "box" },
        ],
        alongWithCompany: null,
        note: null,
        contactPersons: [],
        cause: null,
      },
    ],
    total: 1,
    companyNames: {},
    causes: { deals: {}, contracts: {} },
  };

  it("shows what the Team buys of a Supply from each Supplier, and its History", async () => {
    mockApi({
      [`GET /api/supplies/${PAPER.id}/lines`]: () => Response.json(lines),
      [`GET /api/supplies/${PAPER.id}/history`]: () => Response.json(history),
    });
    renderAt(`/supplies/${PAPER.id}`);

    expect(await screen.findByRole("heading", { name: "Printer paper", level: 1 })).toBeDefined();
    expect(screen.getByText("Also known as A4 paper, Copy paper · counted in box")).toBeDefined();

    const table = screen.getByRole("table", { name: "Bought from Suppliers" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole("cell")
          .map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["Globex", "2.5 box", "€4.20", "€10.50", "Running"],
      ["Initech", "10 box", "€3.00", "€30.00", "Not running"],
    ]);
    expect(within(table).getByRole("link", { name: "Globex" }).getAttribute("href")).toBe(
      `/companies/${GLOBEX}?contract=${lines.items[0]?.contract.id ?? ""}`,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "History" }));
    const panel = await screen.findByRole("tabpanel", { name: "History" });
    expect(within(panel).getByRole("row", { name: /Merged in/ }).textContent).toBe(
      "Merged in–A4 paper",
    );
    expect(within(panel).getByRole("row", { name: /Other name/ }).textContent).toBe(
      "Other name–A4 paper",
    );
    expect(within(panel).getByRole("row", { name: /Unit/ }).textContent).toBe("Unitreambox");
  });

  it("says when there is no such Supply, or nothing is bought of it", async () => {
    mockApi({});
    renderAt(`/supplies/${PAPER.id}`);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This Supply doesn't exist. It may have been merged into another.",
    );

    cleanup();
    mockApi({
      [`GET /api/supplies/${PAPER.id}/lines`]: () =>
        Response.json({ ...lines, items: [], total: 0 }),
    });
    renderAt(`/supplies/${PAPER.id}`);
    expect(await screen.findByText("No supplier Contract lists it yet.")).toBeDefined();
  });
});

const unauthorized: Handler = () => problem("no-session");

describe("Follow-ups", () => {
  const BEN = { id: "77777777-7777-4777-8777-777777777777", displayName: "Ben Bauer" };
  const INTERACTION_ID = "66666666-6666-4666-8666-666666666666";

  const followUp = (overrides: Partial<FollowUp>): FollowUp => ({
    id: crypto.randomUUID(),
    company: { id: COMPANY.id, name: COMPANY.name },
    contactPersons: [],
    users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
    description: "Send the contract",
    dueDate: "2026-12-10",
    interaction: null,
    createdBy: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
    done: null,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
    ...overrides,
  });

  const page = (items: FollowUp[]): FollowUpPage => ({ items, total: items.length });

  /** The listed Follow-up whose description this is. */
  const listed = async (description: string): Promise<HTMLElement> => {
    const heading = await screen.findByRole("heading", { name: new RegExp(description) });
    const item = heading.closest("li");
    if (item === null) throw new Error(`${description} is not listed`);
    return item;
  };

  const USERS = {
    "GET /api/users": () =>
      Response.json({
        items: [
          { id: ADA.id, displayName: ADA.displayName, deactivated: false },
          { ...BEN, deactivated: false },
        ],
      }),
  };

  it("highlights overdue ones by the browser's date, and counts them in the navigation", async () => {
    // 23:30 UTC on 9 December is already 10 December in Berlin, where the tests view from.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T23:30:00Z"));
    mockApi({
      "GET /api/follow-ups/count": () => Response.json({ count: 2 }),
      [`GET /api/users/${ADA.id}/follow-ups`]: () =>
        Response.json(
          page([
            followUp({ description: "Yesterday's", dueDate: "2026-12-09" }),
            followUp({ description: "Today's", dueDate: "2026-12-10" }),
            followUp({ description: "Tomorrow's", dueDate: "2026-12-11" }),
          ]),
        ),
    });
    renderAt("/follow-ups");

    expect(await screen.findByRole("heading", { name: "My Follow-ups" })).toBeDefined();
    expect(within(await listed("Yesterday's")).getByText("Overdue")).toBeDefined();
    expect(within(await listed("Today's")).queryByText("Overdue")).toBeNull();
    expect(within(await listed("Tomorrow's")).queryByText("Overdue")).toBeNull();
    // The due date is a calendar day, shown as it is in every time zone.
    expect(within(await listed("Yesterday's")).getByText(/9 Dec 2026/)).toBeDefined();

    const nav = screen.getByRole("link", { name: /My Follow-ups/ });
    expect(nav.textContent).toContain("2");
    expect(calls.find((c) => c.path === "/api/follow-ups/count")?.search).toBe("?today=2026-12-10");
  });

  it("lists Done ones on request, saying who marked them", async () => {
    mockApi({
      [`GET /api/users/${ADA.id}/follow-ups`]: (url) =>
        Response.json(
          page(
            url.searchParams.get("includeDone") === "true"
              ? [
                  followUp({
                    description: "Handled",
                    dueDate: "2026-12-01",
                    done: {
                      by: { ...BEN, deactivated: false },
                      at: "2026-12-02T10:00:00.000Z",
                    },
                  }),
                ]
              : [],
          ),
        ),
    });
    renderAt("/follow-ups");
    const user = userEvent.setup();
    expect(await screen.findByText("No Follow-ups to do.")).toBeDefined();

    await user.click(screen.getByRole("checkbox", { name: "Show Done ones" }));
    const handled = await listed("Handled");
    expect(within(handled).getByText(/Done by Ben Bauer/)).toBeDefined();
    expect(within(handled).queryByText("Overdue")).toBeNull();
  });

  describe("who may change one", () => {
    const BENS = followUp({
      description: "Ben's call",
      users: [{ ...BEN, deactivated: false }],
    });

    function mockCompany(me: Response): void {
      mockApi({
        "GET /api/auth/me": () => me,
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/follow-ups`]: () => Response.json(page([BENS])),
      });
    }

    async function shown(): Promise<HTMLElement> {
      await userEvent.setup().click(await screen.findByRole("tab", { name: "Follow-ups" }));
      return listed("Ben's call");
    }

    it("shows it read-only to a Member who is not on it and doesn't own its Company", async () => {
      mockCompany(Response.json(session({ ...ADA, role: "member" })));
      renderAt(`/companies/${COMPANY.id}`);
      const item = await shown();
      expect(within(item).getByRole("button", { name: "History" })).toBeDefined();
      expect(within(item).queryByRole("button", { name: "Edit" })).toBeNull();
      expect(within(item).queryByRole("button", { name: "Mark done" })).toBeNull();
    });

    it("offers an Owner and an Admin to edit it and mark it Done", async () => {
      mockCompany(Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])));
      renderAt(`/companies/${COMPANY.id}`);
      let item = await shown();
      expect(within(item).getByRole("button", { name: "Edit" })).toBeDefined();
      expect(within(item).getByRole("button", { name: "Mark done" })).toBeDefined();
      cleanup();

      mockCompany(Response.json(session()));
      renderAt(`/companies/${COMPANY.id}`);
      item = await shown();
      expect(within(item).getByRole("button", { name: "Mark done" })).toBeDefined();
    });

    it("marks it Done with the loaded version, and offers to undo that", async () => {
      let done = false;
      mockApi({
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/follow-ups`]: () =>
          Response.json(
            page([
              followUp({
                id: BENS.id,
                description: "Mine",
                version: done ? 2 : 1,
                done: done
                  ? {
                      by: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
                      at: "2026-12-09T10:00:00.000Z",
                    }
                  : null,
              }),
            ]),
          ),
        [`PATCH /api/follow-ups/${BENS.id}`]: () => {
          done = true;
          return Response.json(followUp({ id: BENS.id, version: 2 }));
        },
      });
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "Follow-ups" }));
      // Done ones are shown here once asked for.
      await user.click(await screen.findByRole("checkbox", { name: "Show Done ones" }));
      await user.click(within(await listed("Mine")).getByRole("button", { name: "Mark done" }));

      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ done: true, version: 1 });
      expect(
        await within(await listed("Mine")).findByRole("button", { name: "Undo" }),
      ).toBeDefined();
    });
  });

  it("plans one from an Interaction, with its Contact persons and Users filled in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
    const interaction: Interaction = {
      id: INTERACTION_ID,
      company: { id: COMPANY.id, name: COMPANY.name },
      contactPersons: [
        {
          id: CONTACT_PERSON.id,
          firstName: "Ada",
          lastName: "Lovelace",
          archived: false,
          movedAway: false,
        },
      ],
      users: [
        { id: ADA.id, displayName: ADA.displayName, deactivated: false },
        { ...BEN, deactivated: false },
      ],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: "2026-12-08T09:00:00.000Z",
      summary: null,
      unanswered: false,
      markedAnswered: false,
      createdAt: "2026-12-08T09:05:00.000Z",
      updatedAt: "2026-12-08T09:05:00.000Z",
      version: 1,
    };
    mockApi({
      ...USERS,
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
        Response.json({ items: [interaction], total: 1 }),
      [`POST /api/companies/${COMPANY.id}/follow-ups`]: () =>
        Response.json(followUp({}), { status: 201 }),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Interactions" }));
    await user.click(await screen.findByRole("button", { name: "Plan follow-up" }));

    const dialog = screen.getByRole("dialog", { name: "Plan follow-up" });
    const users = within(dialog).getByRole("group", { name: "Users it is for *" });
    expect(await within(users).findByRole("checkbox", { name: "Ben Bauer" })).toHaveProperty(
      "checked",
      true,
    );
    expect(within(users).getByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
      "checked",
      true,
    );
    const contactPersons = within(dialog).getByRole("group", { name: "Contact persons" });
    expect(within(contactPersons).getByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
      "checked",
      true,
    );
    const due = within(dialog).getByLabelText("Due date *");
    // The date picker starts at the browser's today.
    expect(due.getAttribute("min")).toBe("2026-12-09");
    expect(within(dialog).getByText(/After the Call on 8 Dec 2026/)).toBeDefined();

    // The browser checks the description is there.
    await user.click(within(dialog).getByRole("button", { name: "Plan follow-up" }));
    expect(within(dialog).getByText("Say what to do.")).toBeDefined();

    const description = within(dialog).getByRole("textbox", { name: "What to do *" });
    expect(description.getAttribute("maxlength")).toBe("500");
    await user.type(description, "  Send the offer  ");
    fireEvent.change(due, { target: { value: "2026-12-12" } });
    await user.click(within(users).getByRole("checkbox", { name: "Ben Bauer" }));
    await user.click(within(dialog).getByRole("button", { name: "Plan follow-up" }));

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      description: "Send the offer",
      dueDate: "2026-12-12",
      userIds: [ADA.id],
      contactPersonIds: [CONTACT_PERSON.id],
      interactionId: INTERACTION_ID,
    });
  });

  describe("planned from an Interaction", () => {
    const TOM = { id: "88888888-8888-4888-8888-888888888888", firstName: "Tom", lastName: "Meier" };
    const after = (overrides: Partial<Interaction>): Interaction => ({
      id: INTERACTION_ID,
      company: { id: COMPANY.id, name: COMPANY.name },
      contactPersons: [
        {
          id: CONTACT_PERSON.id,
          firstName: "Ada",
          lastName: "Lovelace",
          archived: false,
          movedAway: false,
        },
      ],
      users: [{ ...BEN, deactivated: false }],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: "2026-12-08T09:00:00.000Z",
      summary: null,
      unanswered: false,
      markedAnswered: false,
      createdAt: "2026-12-08T09:05:00.000Z",
      updatedAt: "2026-12-08T09:05:00.000Z",
      version: 1,
      ...overrides,
    });

    const planFrom = async (
      interaction: Interaction,
      more: Record<string, Handler> = {},
    ): Promise<HTMLElement> => {
      mockApi({
        ...USERS,
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
          Response.json({ items: [interaction], total: 1 }),
        ...more,
      });
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      await user.click(await screen.findByRole("button", { name: "Plan follow-up" }));
      return screen.getByRole("dialog", { name: "Plan follow-up" });
    };

    it("starts with the planner when none of its Users is active any more", async () => {
      // Ben has lost access, so he isn't offered.
      const dialog = await planFrom(after({ users: [{ ...BEN, deactivated: true }] }), {
        "GET /api/users": () =>
          Response.json({
            items: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
          }),
      });

      const users = within(dialog).getByRole("group", { name: "Users it is for *" });
      expect(await within(users).findByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
        "checked",
        true,
      );
      expect(within(users).queryByRole("checkbox", { name: /Ben Bauer/ })).toBeNull();
    });

    it("leaves out Contact persons who have moved to another Company", async () => {
      const dialog = await planFrom(
        after({
          contactPersons: [
            {
              id: CONTACT_PERSON.id,
              firstName: "Ada",
              lastName: "Lovelace",
              archived: false,
              movedAway: false,
            },
            { ...TOM, archived: false, movedAway: true },
          ],
        }),
      );

      const contactPersons = within(dialog).getByRole("group", { name: "Contact persons" });
      expect(
        await within(contactPersons).findByRole("checkbox", { name: "Ada Lovelace" }),
      ).toHaveProperty("checked", true);
      expect(within(contactPersons).queryByRole("checkbox", { name: /Tom Meier/ })).toBeNull();
    });
  });

  describe("the Mark done offer", () => {
    const LOGGED: Interaction = {
      id: INTERACTION_ID,
      company: { id: COMPANY.id, name: COMPANY.name },
      contactPersons: [
        {
          id: CONTACT_PERSON.id,
          firstName: "Ada",
          lastName: "Lovelace",
          archived: false,
          movedAway: false,
        },
      ],
      users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: "2026-12-09T09:00:00.000Z",
      summary: null,
      unanswered: false,
      markedAnswered: false,
      createdAt: "2026-12-08T09:05:00.000Z",
      updatedAt: "2026-12-08T09:05:00.000Z",
      version: 1,
    };

    /** The Company's Follow-ups as the API lists them: not Done unless Done ones are asked for. */
    const companyFollowUps =
      (all: () => FollowUp[]) =>
      (url: URL): Response =>
        Response.json(
          page(
            url.searchParams.get("includeDone") === "true"
              ? all()
              : all().filter((item) => item.done === null),
          ),
        );

    const companyPage = (followUps: () => FollowUp[], more: Record<string, Handler> = {}) => {
      mockApi({
        ...USERS,
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/interactions`]: () =>
          Response.json({ items: [], total: 0 }),
        [`GET /api/companies/${COMPANY.id}/follow-ups`]: companyFollowUps(followUps),
        [`POST /api/companies/${COMPANY.id}/interactions`]: () =>
          Response.json(LOGGED, { status: 201 }),
        ...more,
      });
      renderAt(`/companies/${COMPANY.id}`);
    };

    const logInteraction = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole("tab", { name: "Interactions" }));
      await user.click(await screen.findByRole("button", { name: "Log Interaction" }));
      const dialog = screen.getByRole("dialog", { name: "Log Interaction" });
      const contactPersons = within(dialog).getByRole("group", { name: "Contact persons *" });
      await user.click(
        await within(contactPersons).findByRole("checkbox", { name: "Ada Lovelace" }),
      );
      await user.click(within(dialog).getByRole("button", { name: "Log Interaction" }));
    };

    it("offers Mark done on the User's Follow-ups at that Company after logging an Interaction", async () => {
      const mine = followUp({ description: "Mine to do" });
      const bens = followUp({
        description: "Ben's to do",
        users: [{ ...BEN, deactivated: false }],
      });
      const marked: FollowUp = {
        ...mine,
        version: 2,
        done: {
          by: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
          at: "2026-12-09T10:00:00.000Z",
        },
      };
      let done = false;
      companyPage(() => [done ? marked : mine, bens], {
        [`PATCH /api/follow-ups/${mine.id}`]: () => {
          done = true;
          return Response.json(marked);
        },
      });
      const user = userEvent.setup();
      await logInteraction(user);

      const offer = await screen.findByRole("region", { name: "Your Follow-ups at Acme GmbH" });
      expect(within(offer).getByText(/Mine to do/)).toBeDefined();
      expect(within(offer).queryByText(/Ben's to do/)).toBeNull();
      // Logging an Interaction never marks one Done: the User does.
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);

      await user.click(within(offer).getByRole("button", { name: "Mark done" }));
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ done: true, version: 1 });
      // It stays in view, marked Done, so it can be undone.
      expect(await within(offer).findByRole("button", { name: "Undo" })).toBeDefined();
      expect(within(offer).getByText(/Done by Ada Lovelace/)).toBeDefined();
    });

    it("offers them while the Company's Done Follow-ups are shown too", async () => {
      const mine = followUp({ description: "Mine to do" });
      const old = followUp({
        description: "Long done",
        done: {
          by: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
          at: "2026-11-01T10:00:00.000Z",
        },
      });
      companyPage(() => [old, mine]);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("tab", { name: "Follow-ups" }));
      await user.click(await screen.findByRole("checkbox", { name: "Show Done ones" }));
      expect(await listed("Long done")).toBeDefined();

      await logInteraction(user);

      const offer = await screen.findByRole("region", { name: "Your Follow-ups at Acme GmbH" });
      expect(within(offer).getByText(/Mine to do/)).toBeDefined();
      expect(within(offer).queryByText(/Long done/)).toBeNull();
    });
  });

  it("shows a Follow-up's History, with Done and due dates in words", async () => {
    const item = followUp({ description: "Tracked" });
    mockApi({
      [`GET /api/users/${ADA.id}/follow-ups`]: () => Response.json(page([item])),
      [`GET /api/follow-ups/${item.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T00:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: { deals: {}, contracts: {} },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "edited",
              at: "2026-12-09T10:00:00.000Z",
              author: { ...BEN, deactivated: false },
              changes: [
                { field: "done", old: "false", new: "true" },
                { field: "dueDate", old: "2026-12-10", new: "2026-12-12" },
              ],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: null,
            },
          ],
        } satisfies HistoryPage),
    });
    renderAt("/follow-ups");
    const user = userEvent.setup();
    await user.click(within(await listed("Tracked")).getByRole("button", { name: "History" }));

    const rows = (await screen.findAllByRole("row")).map((row) => row.textContent);
    expect(rows).toContain("DoneNoYes");
    expect(rows).toContain("Due date10 Dec 202612 Dec 2026");
  });
  describe("archiving", () => {
    const MINE = followUp({ description: "Planned by mistake", version: 3 });

    function mockCompany(me: Response, handlers: Record<string, Handler> = {}): void {
      mockApi({
        "GET /api/auth/me": () => me,
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [CONTACT_PERSON], total: 1 }),
        [`GET /api/companies/${COMPANY.id}/follow-ups`]: () => Response.json(page([MINE])),
        [`POST /api/follow-ups/${MINE.id}/archive`]: () => new Response(null, { status: 204 }),
        ...handlers,
      });
    }

    async function shown(): Promise<HTMLElement> {
      await userEvent.setup().click(await screen.findByRole("tab", { name: "Follow-ups" }));
      return listed("Planned by mistake");
    }

    it("offers an Admin Archive, with an optional note and the loaded version", async () => {
      mockCompany(Response.json(session()));
      renderAt(`/companies/${COMPANY.id}`);
      const user = userEvent.setup();
      await user.click(within(await shown()).getByRole("button", { name: "Archive" }));

      const dialog = screen.getByRole("dialog", { name: "Archive this Follow-up?" });
      expect(
        within(dialog).getByText("Visible to everyone in History. Can't be changed later."),
      ).toBeDefined();
      await user.type(
        within(dialog).getByRole("textbox", { name: "Note (optional)" }),
        "Planned at the wrong Company.",
      );
      await user.click(within(dialog).getByRole("button", { name: "Archive" }));

      await vi.waitFor(() => {
        expect(calls.find((c) => c.path.endsWith("/archive"))).toMatchObject({
          path: `/api/follow-ups/${MINE.id}/archive`,
          body: { version: 3, note: "Planned at the wrong Company." },
        });
      });
      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("offers an Owner who is a Member Archive on their Company's Follow-ups", async () => {
      mockCompany(Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])));
      renderAt(`/companies/${COMPANY.id}`);
      expect(within(await shown()).getByRole("button", { name: "Archive" })).toBeDefined();
    });

    it("hides Archive from a Member who isn't an Owner, even one it is for", async () => {
      mockCompany(Response.json(session({ ...ADA, role: "member" })));
      renderAt(`/companies/${COMPANY.id}`);
      const item = await shown();
      expect(within(item).getByRole("button", { name: "Edit" })).toBeDefined();
      expect(within(item).queryByRole("button", { name: "Archive" })).toBeNull();
    });
  });

  describe("shown by a link", () => {
    it("opens the Follow-ups tab, loads pages until it is there, and scrolls to it, Done or not", async () => {
      const others = Array.from({ length: 50 }, (_, index) =>
        followUp({ description: `Other call ${String(index)}` }),
      );
      const target = followUp({
        description: "Send the Angebot",
        done: { by: { ...BEN, deactivated: false }, at: "2026-12-02T10:00:00.000Z" },
      });
      mockApi({
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/follow-ups`]: (url) =>
          Response.json(
            url.searchParams.get("includeDone") !== "true"
              ? page([])
              : url.searchParams.get("offset") === "0"
                ? { items: others, total: 51 }
                : { items: [target], total: 51 },
          ),
      });
      renderAt(`/companies/${COMPANY.id}?followUp=${target.id}`);

      expect(await screen.findByRole("tab", { name: "Follow-ups", selected: true })).toBeDefined();
      const item = await listed("Send the Angebot");
      expect(item.getAttribute("aria-current")).toBe("true");
      expect((await listed("Other call 0")).getAttribute("aria-current")).toBe(null);
      expect(screen.getByRole("checkbox", { name: "Show Done ones" })).toHaveProperty(
        "checked",
        true,
      );
      await vi.waitFor(() => {
        expect(scrolled).toEqual([item]);
      });
    });
  });
});

describe("Deals", () => {
  const BEN = { id: "77777777-7777-4777-8777-777777777777", displayName: "Ben Bauer" };
  const LICENCE = { id: "99999999-9999-4999-8999-999999999991", name: "Licence", price: 49_900 };
  const SUPPORT = {
    id: "99999999-9999-4999-8999-999999999992",
    name: "Support plan",
    price: 12_000,
  };
  const STAGES: Stage[] = [
    { id: "88888888-8888-4888-8888-888888888881", name: "Qualified", position: 1, version: 1 },
    { id: "88888888-8888-4888-8888-888888888882", name: "Proposal", position: 2, version: 1 },
  ];
  const ada = { id: ADA.id, displayName: ADA.displayName, deactivated: false };

  const deal = (overrides: Partial<Deal>): Deal => ({
    id: crypto.randomUUID(),
    company: { id: COMPANY.id, name: COMPANY.name },
    title: "Licences for 2027",
    users: [ada],
    expectedCloseDate: "2027-01-31",
    state: "open",
    stage: { id: STAGES[0]?.id ?? "", name: "Qualified", position: 1 },
    lines: [
      {
        product: { id: LICENCE.id, name: "Licence", retired: false },
        quantity: 2,
        price: 49_900,
        amount: 99_800,
      },
    ],
    discount: null,
    currency: "EUR",
    subtotal: 99_800,
    discountAmount: 0,
    total: 99_800,
    decided: null,
    createdBy: ada,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
    ...overrides,
  });

  function mockCompany(deals: Deal[], handlers: Record<string, Handler> = {}): void {
    mockApi({
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/deals`]: () =>
        Response.json({ items: deals, total: deals.length } satisfies DealPage),
      "GET /api/products": () =>
        Response.json({
          currency: "EUR",
          items: [LICENCE, SUPPORT].map((p) => ({ ...p, retired: false, version: 1 })),
        }),
      "GET /api/stages": () => Response.json({ items: STAGES }),
      "GET /api/users": () => Response.json({ items: [ada, { ...BEN, deactivated: false }] }),
      ...handlers,
    });
  }

  /** Opens the Company's Deals tab. */
  async function dealsTab(): Promise<void> {
    renderAt(`/companies/${COMPANY.id}`);
    await userEvent.setup().click(await screen.findByRole("tab", { name: "Deals" }));
  }

  /** The listed Deal whose title this is. */
  const listed = async (title: string): Promise<HTMLElement> => {
    const heading = await screen.findByRole("heading", { name: title });
    const item = heading.closest("li");
    if (item === null) throw new Error(`${title} is not listed`);
    return item;
  };

  it("lists a Company's Deals with their Stage, expected close date, Users and total", async () => {
    mockCompany([
      deal({
        title: "Support",
        users: [ada, { ...BEN, deactivated: true }],
        stage: { id: STAGES[1]?.id ?? "", name: "Proposal", position: 2 },
        expectedCloseDate: "2027-03-01",
        discount: { kind: "percent", value: 10 },
        subtotal: 12_000,
        discountAmount: 1_200,
        total: 10_800,
      }),
    ]);
    await dealsTab();

    const item = await listed("Support");
    expect(item.textContent).toContain("Proposal");
    expect(item.textContent).toContain("closes 1 Mar 2027");
    expect(item.textContent).toContain("Ada Lovelace, Ben Bauer (no longer has access)");
    expect(within(item).getByText("€108.00")).toBeDefined();
  });

  it("says when a Company has no Deals", async () => {
    mockCompany([]);
    await dealsTab();
    expect(await screen.findByText("No Deals yet.")).toBeDefined();
  });

  it("opens a Deal with lines and a Discount, showing the total as the User types", async () => {
    mockCompany([], {
      [`POST /api/companies/${COMPANY.id}/deals`]: () => Response.json(deal({}), { status: 201 }),
    });
    await dealsTab();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open deal" }));
    const dialog = screen.getByRole("dialog", { name: "Open deal" });

    // The browser checks what it can before sending.
    await user.click(within(dialog).getByRole("button", { name: "Open deal" }));
    expect(within(dialog).getByText("Give the Deal a title.")).toBeDefined();
    expect(within(dialog).getByText("Choose the day it is expected to close.")).toBeDefined();
    expect(within(dialog).getByText("Choose a Product.")).toBeDefined();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    await user.type(within(dialog).getByLabelText("Title *"), "  Licences and support ");
    fireEvent.change(within(dialog).getByLabelText("Expected close date *"), {
      target: { value: "2027-01-31" },
    });
    // The first Stage and the signed-in User to start with.
    expect(within(dialog).getByLabelText<HTMLSelectElement>("Stage").value).toBe(STAGES[0]?.id);
    const users = within(dialog).getByRole("group", { name: "Users it is for *" });
    expect(await within(users).findByRole("checkbox", { name: "Ada Lovelace" })).toHaveProperty(
      "checked",
      true,
    );

    await within(dialog).findByRole("option", { name: "Licence (€499.00)" });
    await user.selectOptions(within(dialog).getByLabelText("Product 1"), "Licence (€499.00)");
    await user.clear(within(dialog).getByLabelText("Quantity 1"));
    await user.type(within(dialog).getByLabelText("Quantity 1"), "2,5");
    await user.click(within(dialog).getByRole("button", { name: "Add line" }));
    await user.selectOptions(within(dialog).getByLabelText("Product 2"), "Support plan (€120.00)");
    // 49,900 × 2.5 = 124,750 and 12,000 × 1: 136,750 in all.
    const totals = within(dialog).getByRole("group", { name: "Total" });
    expect(totals.textContent).toContain("Subtotal€1,367.50");

    await user.selectOptions(within(dialog).getByLabelText("Discount"), "Percentage");
    await user.type(within(dialog).getByLabelText("Discount %"), "12.5");
    // 12.5% of 136,750 is 17,093.75, rounded half up to 17,094.
    expect(totals.textContent).toContain("Discount−€170.94");
    expect(totals.textContent).toContain("Total€1,196.56");

    await user.selectOptions(within(dialog).getByLabelText("Discount"), "Amount");
    await user.type(within(dialog).getByLabelText("Discount amount"), "2000");
    // Never below zero.
    expect(totals.textContent).toContain("Discount−€1,367.50");
    expect(totals.textContent).toContain("Total€0.00");
    await user.clear(within(dialog).getByLabelText("Discount amount"));
    await user.type(within(dialog).getByLabelText("Discount amount"), "100");
    expect(totals.textContent).toContain("Total€1,267.50");

    await user.click(within(dialog).getByRole("button", { name: "Open deal" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      title: "Licences and support",
      expectedCloseDate: "2027-01-31",
      stageId: STAGES[0]?.id,
      userIds: [ADA.id],
      lines: [
        { productId: LICENCE.id, quantity: 2.5 },
        { productId: SUPPORT.id, quantity: 1 },
      ],
      discount: { kind: "amount", value: 10_000 },
    });
  });

  it("shows the API's refusals at their fields", async () => {
    mockCompany([], {
      [`POST /api/companies/${COMPANY.id}/deals`]: () =>
        problem("invalid-request", {
          errors: [{ path: "/lines/0/productId", message: "Licence has been retired." }],
        }),
    });
    await dealsTab();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open deal" }));
    const dialog = screen.getByRole("dialog", { name: "Open deal" });
    await user.type(within(dialog).getByLabelText("Title *"), "Licences");
    fireEvent.change(within(dialog).getByLabelText("Expected close date *"), {
      target: { value: "2027-01-31" },
    });
    await within(dialog).findByRole("option", { name: "Licence (€499.00)" });
    await user.selectOptions(within(dialog).getByLabelText("Product 1"), "Licence (€499.00)");
    await user.click(within(dialog).getByRole("button", { name: "Open deal" }));

    expect(await within(dialog).findByText("Licence has been retired.")).toBeDefined();
  });

  it("edits a Deal, keeping a retired Product on it, and moves it to another Stage", async () => {
    const opened = deal({
      version: 4,
      lines: [
        {
          product: { id: "99999999-9999-4999-8999-999999999993", name: "Old plan", retired: true },
          quantity: 1,
          price: 1_000,
          amount: 1_000,
        },
      ],
      discount: { kind: "amount", value: 250 },
      subtotal: 1_000,
      discountAmount: 250,
      total: 750,
    });
    mockCompany([opened], {
      [`PATCH /api/deals/${opened.id}`]: () => Response.json(deal({ version: 5 })),
    });
    await dealsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Licences for 2027")).getByRole("button", { name: "Edit" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Deal" });

    expect(within(dialog).getByLabelText<HTMLInputElement>("Title *").value).toBe(
      "Licences for 2027",
    );
    expect(within(dialog).getByLabelText<HTMLInputElement>("Discount amount").value).toBe("2.50");
    const product = within(dialog).getByLabelText<HTMLSelectElement>("Product 1");
    expect(product.selectedOptions[0]?.textContent).toBe("Old plan (retired, €10.00)");
    expect(within(dialog).getByRole("group", { name: "Total" }).textContent).toContain(
      "Total€7.50",
    );

    await user.selectOptions(within(dialog).getByLabelText("Stage"), "Proposal");
    await user.clear(within(dialog).getByLabelText("Quantity 1"));
    await user.type(within(dialog).getByLabelText("Quantity 1"), "3");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      version: 4,
      title: "Licences for 2027",
      expectedCloseDate: "2027-01-31",
      stageId: STAGES[1]?.id,
      userIds: [ADA.id],
      lines: [{ productId: "99999999-9999-4999-8999-999999999993", quantity: 3 }],
      discount: { kind: "amount", value: 250 },
    });
  });

  it("shows a Deal's History, with Stages, lines and Discounts in words", async () => {
    const item = deal({});
    mockCompany([item], {
      [`GET /api/deals/${item.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T00:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: { deals: {}, contracts: {} },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "edited",
              at: "2026-12-09T10:00:00.000Z",
              author: { ...BEN, deactivated: false },
              changes: [
                { field: "state", old: "open", new: "lost" },
                { field: "stage", old: "Qualified", new: "Proposal" },
                { field: "discount", old: "500", new: "12.5%" },
                { field: "lines", old: "Licence × 2", new: "Licence × 3" },
              ],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: null,
            },
          ],
        } satisfies HistoryPage),
    });
    await dealsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Licences for 2027")).getByRole("button", { name: "History" }),
    );

    const rows = (await screen.findAllByRole("row")).map((row) => row.textContent);
    expect(rows).toContain("StateOpenLost");
    expect(rows).toContain("StageQualifiedProposal");
    expect(rows).toContain("Discount€5.0012.5%");
    expect(rows).toContain("ProductLicence × 2Licence × 3");
  });

  describe("losing", () => {
    it("lets an Admin lose an open Deal after confirming, with the version it was loaded at", async () => {
      const item = deal({ version: 3 });
      mockCompany([item], {
        [`POST /api/deals/${item.id}/lose`]: () =>
          Response.json(
            deal({
              ...item,
              state: "lost",
              stage: null,
              decided: { by: ada, at: "2026-12-09T14:00:00.000Z" },
              version: 4,
            }),
          ),
      });
      await dealsTab();
      const user = userEvent.setup();

      await user.click(
        within(await listed("Licences for 2027")).getByRole("button", { name: "Lose" }),
      );
      const dialog = screen.getByRole("dialog", { name: "Lose this Deal?" });
      expect(calls.some((c) => c.method === "POST")).toBe(false);
      await user.click(within(dialog).getByRole("button", { name: "Lose deal" }));

      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: `/api/deals/${item.id}/lose`,
        body: { version: 3 },
      });
    });

    it("lets an Owner of the Company lose it", async () => {
      mockCompany([deal({})], {
        "GET /api/auth/me": () =>
          Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
      });
      await dealsTab();
      expect(
        within(await listed("Licences for 2027")).getByRole("button", { name: "Lose" }),
      ).toBeDefined();
    });

    it("offers no Lose to a Member who isn't an Owner of the Company", async () => {
      mockCompany([deal({})], {
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      });
      await dealsTab();
      const item = await listed("Licences for 2027");
      expect(within(item).getByRole("button", { name: "Edit" })).toBeDefined();
      expect(within(item).queryByRole("button", { name: "Lose" })).toBeNull();
    });

    it("tells someone the API refuses to ask an Owner", async () => {
      const item = deal({});
      mockCompany([item], {
        [`POST /api/deals/${item.id}/lose`]: () => problem("cannot-decide-deal"),
      });
      await dealsTab();
      const user = userEvent.setup();
      await user.click(
        within(await listed("Licences for 2027")).getByRole("button", { name: "Lose" }),
      );
      const dialog = screen.getByRole("dialog", { name: "Lose this Deal?" });
      await user.click(within(dialog).getByRole("button", { name: "Lose deal" }));

      expect(
        await within(dialog).findByText(
          `Only an Owner of ${COMPANY.name} or an Admin can lose its Deals. Ask an Owner.`,
        ),
      ).toBeDefined();
    });

    it("shows a lost Deal as lost, with neither Edit nor Lose", async () => {
      mockCompany([
        deal({
          state: "lost",
          stage: null,
          decided: { by: { ...BEN, deactivated: false }, at: "2026-12-08T10:00:00.000Z" },
        }),
      ]);
      await dealsTab();
      const item = await listed("Licences for 2027");
      expect(item.textContent).toContain("Lost by Ben Bauer on 8 Dec 2026");
      expect(within(item).queryByRole("button", { name: "Edit" })).toBeNull();
      expect(within(item).queryByRole("button", { name: "Lose" })).toBeNull();
    });
  });

  describe("winning", () => {
    const wonAs = (item: Deal): Deal =>
      deal({
        ...item,
        state: "won",
        stage: null,
        decided: { by: ada, at: "2026-12-09T14:00:00.000Z" },
        version: item.version + 1,
      });

    async function openWinDialog(): Promise<HTMLElement> {
      await userEvent
        .setup()
        .click(within(await listed("Licences for 2027")).getByRole("button", { name: "Win" }));
      return screen.getByRole("dialog", { name: "Win this Deal?" });
    }

    it("lets an Admin win an open Deal into a one-time Contract starting on a day they choose", async () => {
      const item = deal({ version: 3 });
      mockCompany([item], {
        [`POST /api/deals/${item.id}/win`]: () => Response.json(wonAs(item)),
      });
      await dealsTab();
      const user = userEvent.setup();

      const dialog = await openWinDialog();
      expect(dialog.textContent).toContain("Licence × 2");
      await user.selectOptions(within(dialog).getByLabelText("Term"), "One-time");
      fireEvent.change(within(dialog).getByLabelText("Start date"), {
        target: { value: "2026-12-15" },
      });
      expect(calls.some((c) => c.method === "POST")).toBe(false);
      await user.click(within(dialog).getByRole("button", { name: "Win deal" }));

      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(calls.find((c) => c.method === "POST")).toMatchObject({
        path: `/api/deals/${item.id}/win`,
        body: { version: 3, term: "one-time", startDate: "2026-12-15" },
      });
    });

    it("wins into an ongoing Contract starting today unless told otherwise", async () => {
      const item = deal({});
      mockCompany([item], {
        [`POST /api/deals/${item.id}/win`]: () => Response.json(wonAs(item)),
      });
      await dealsTab();

      const dialog = await openWinDialog();
      expect(within(dialog).getByLabelText<HTMLSelectElement>("Term").value).toBe("ongoing");
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Win deal" }));

      await vi.waitFor(() => {
        expect(calls.find((c) => c.method === "POST")?.body).toEqual({
          version: 1,
          term: "ongoing",
        });
      });
    });

    it("lets an Owner of the Company win it, and offers no Win to a Member who isn't one", async () => {
      mockCompany([deal({})], {
        "GET /api/auth/me": () =>
          Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
      });
      await dealsTab();
      expect(
        within(await listed("Licences for 2027")).getByRole("button", { name: "Win" }),
      ).toBeDefined();
      cleanup();

      mockCompany([deal({})], {
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      });
      await dealsTab();
      const item = await listed("Licences for 2027");
      expect(within(item).getByRole("button", { name: "Edit" })).toBeDefined();
      expect(within(item).queryByRole("button", { name: "Win" })).toBeNull();
    });

    it("tells someone the API refuses to ask an Owner", async () => {
      const item = deal({});
      mockCompany([item], {
        [`POST /api/deals/${item.id}/win`]: () => problem("cannot-decide-deal"),
      });
      await dealsTab();

      const dialog = await openWinDialog();
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Win deal" }));

      expect(
        await within(dialog).findByText(
          `Only an Owner of ${COMPANY.name} or an Admin can win its Deals. Ask an Owner.`,
        ),
      ).toBeDefined();
    });

    it("shows a won Deal as won, with neither Edit, Win nor Lose", async () => {
      mockCompany([wonAs(deal({}))]);
      await dealsTab();
      const item = await listed("Licences for 2027");
      expect(item.textContent).toContain("Won by Ada Lovelace on 9 Dec 2026");
      for (const name of ["Edit", "Win", "Lose"]) {
        expect(within(item).queryByRole("button", { name })).toBeNull();
      }
    });
  });

  describe("archiving", () => {
    it("lets an Admin archive a Deal, won or lost too, with an optional note and the loaded version", async () => {
      const item = deal({
        state: "lost",
        stage: null,
        decided: { by: ada, at: "2026-12-08T10:00:00.000Z" },
        version: 4,
      });
      mockCompany([item], {
        [`POST /api/deals/${item.id}/archive`]: () => new Response(null, { status: 204 }),
      });
      await dealsTab();
      const user = userEvent.setup();

      await user.click(
        within(await listed("Licences for 2027")).getByRole("button", { name: "Archive" }),
      );
      const dialog = screen.getByRole("dialog", { name: "Archive this Deal?" });
      expect(dialog.textContent).toContain("no longer counts for Acme GmbH's Relationships");
      await user.type(
        within(dialog).getByRole("textbox", { name: "Note (optional)" }),
        "Opened by mistake.",
      );
      await user.click(within(dialog).getByRole("button", { name: "Archive" }));

      await vi.waitFor(() => {
        expect(calls.find((c) => c.method === "POST")).toMatchObject({
          path: `/api/deals/${item.id}/archive`,
          body: { version: 4, note: "Opened by mistake." },
        });
      });
      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("offers an Owner of the Company Archive, and a Member who isn't one none", async () => {
      mockCompany([deal({})], {
        "GET /api/auth/me": () =>
          Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
      });
      await dealsTab();
      expect(
        within(await listed("Licences for 2027")).getByRole("button", { name: "Archive" }),
      ).toBeDefined();

      cleanup();
      mockCompany([deal({})], {
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
      });
      await dealsTab();
      const item = await listed("Licences for 2027");
      expect(within(item).getByRole("button", { name: "Edit" })).toBeDefined();
      expect(within(item).queryByRole("button", { name: "Archive" })).toBeNull();
    });
  });

  describe("the Pipeline page", () => {
    const GLOBEX = { id: "55555555-5555-4555-8555-555555555555", name: "Globex" };
    const pipeline = (items: Deal[], counts: [number, number][]): DealPipeline => ({
      currency: "EUR",
      stages: STAGES.map((stage, index) => ({
        stage: { id: stage.id, name: stage.name, position: stage.position },
        count: counts[index]?.[0] ?? 0,
        total: counts[index]?.[1] ?? 0,
      })),
      items,
      total: items.length,
    });

    const small = deal({ title: "Small", total: 49_900 });
    const big = deal({
      title: "Big",
      company: GLOBEX,
      users: [{ ...BEN, deactivated: false }],
      stage: { id: STAGES[1]?.id ?? "", name: "Proposal", position: 2 },
      total: 250_000,
    });
    const gone = deal({
      title: "Gone",
      state: "lost",
      stage: null,
      decided: { by: ada, at: "2026-12-08T10:00:00.000Z" },
    });

    /** The API's answers: everything, or only Ada's with `userId`, or the decided ones. */
    function mockPipeline(): void {
      mockApi({
        "GET /api/deals": (url) => {
          const states = url.searchParams.getAll("state");
          if (states.includes("won") || states.includes("lost")) {
            return Response.json(pipeline([gone], []));
          }
          return url.searchParams.get("userId") === ADA.id
            ? Response.json(pipeline([small], [[1, 49_900]]))
            : Response.json(
                pipeline(
                  [small, big],
                  [
                    [1, 49_900],
                    [1, 250_000],
                  ],
                ),
              );
        },
      });
    }

    /** The Stage's column, by its heading. */
    const column = async (name: string): Promise<HTMLElement> => {
      const heading = await screen.findByRole("heading", { name });
      const section = heading.closest("section");
      if (section === null) throw new Error(`${name} is not a column`);
      return section;
    };

    it("is in the navigation", async () => {
      mockApi({ "GET /api/companies": () => Response.json({ items: [], total: 0 }) });
      renderAt("/");
      expect((await screen.findByRole("link", { name: "Pipeline" })).getAttribute("href")).toBe(
        "/pipeline",
      );
    });

    it("groups the open Deals by Stage, in order, with each Stage's count and total", async () => {
      mockPipeline();
      renderAt("/pipeline");

      const qualified = await column("Qualified");
      expect(within(qualified).getByText("1 Deal · €499.00")).toBeDefined();
      expect(within(qualified).getByRole("heading", { name: "Small" })).toBeDefined();
      expect(qualified.textContent).toContain(COMPANY.name);
      const proposal = await column("Proposal");
      expect(within(proposal).getByText("1 Deal · €2,500.00")).toBeDefined();
      expect(within(proposal).getByRole("heading", { name: "Big" })).toBeDefined();
      expect(within(proposal).getByRole("link", { name: "Globex" })).toBeDefined();
      expect(proposal.textContent).toContain("Ben Bauer");
      const headings = screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent);
      expect(headings.slice(0, 2)).toEqual(["Qualified", "Proposal"]);
      expect(calls.find((c) => c.path === "/api/deals")?.search).not.toContain("userId");
    });

    it("narrows to the signed-in User's Deals with My Deals", async () => {
      mockPipeline();
      renderAt("/pipeline");
      await within(await column("Proposal")).findByRole("heading", { name: "Big" });

      await userEvent.setup().click(screen.getByRole("checkbox", { name: "My Deals" }));

      await vi.waitFor(async () => {
        expect(within(await column("Proposal")).queryByRole("heading", { name: "Big" })).toBeNull();
      });
      expect(within(await column("Proposal")).getByText("0 Deals · €0.00")).toBeDefined();
      expect(
        within(await column("Qualified")).getByRole("heading", { name: "Small" }),
      ).toBeDefined();
      expect(
        calls.some((c) => c.path === "/api/deals" && c.search.includes(`userId=${ADA.id}`)),
      ).toBe(true);
    });

    it("lists won and lost Deals", async () => {
      mockPipeline();
      renderAt("/pipeline");

      const decided = await column("Won and lost");
      expect(await within(decided).findByRole("heading", { name: "Gone" })).toBeDefined();
      expect(decided.textContent).toContain("Lost by Ada Lovelace on 8 Dec 2026");
      expect(
        calls.some((c) => c.path === "/api/deals" && c.search.includes("state=won&state=lost")),
      ).toBe(true);
    });
  });
  it("links a Relationship change in the Company's History to the Deal behind it", async () => {
    const opened = deal({ title: "Licences for 2027" });
    mockCompany([opened, deal({ title: "Support" })], {
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T12:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: {
            deals: { [opened.id]: { title: "Licences for 2027", archived: false } },
            contracts: {},
          },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "edited",
              at: "2026-12-02T09:05:00.000Z",
              author: ada,
              changes: [{ field: "relationships", old: null, new: "prospect" }],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: { kind: "deal", id: opened.id },
            },
          ],
        } satisfies HistoryPage),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(
      await within(history).findByRole("heading", { name: "Edited by Ada Lovelace" }),
    ).toBeDefined();
    await user.click(within(history).getByRole("link", { name: "Deal Licences for 2027" }));

    expect(await screen.findByRole("tab", { name: "Deals", selected: true })).toBeDefined();
    expect((await listed("Licences for 2027")).getAttribute("aria-current")).toBe("true");
    expect((await listed("Support")).getAttribute("aria-current")).toBe(null);
  });

  it("names a Deal or Contract archived since as the cause, without a link to it", async () => {
    const gone = deal({ title: "Licences for 2027" });
    const contractId = crypto.randomUUID();
    const entry = (cause: { kind: "deal" | "contract"; id: string }) => ({
      id: crypto.randomUUID(),
      kind: "edited" as const,
      at: "2026-12-02T09:05:00.000Z",
      author: ada,
      changes: [{ field: "relationships", old: null, new: "prospect" }],
      note: null,
      alongWithCompany: null,
      contactPersons: [],
      cause,
    });
    mockCompany([], {
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T12:00:00.000Z",
          total: 2,
          companyNames: {},
          causes: {
            deals: { [gone.id]: { title: "Licences for 2027", archived: true } },
            contracts: {
              [contractId]: { kind: "sales", startDate: "2026-01-15", archived: true },
            },
          },
          items: [
            entry({ kind: "deal", id: gone.id }),
            entry({ kind: "contract", id: contractId }),
          ],
        } satisfies HistoryPage),
    });
    renderAt(`/companies/${COMPANY.id}`);
    await userEvent.setup().click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(
      (await within(history).findAllByText(/Because of/)).map((cause) => cause.textContent),
    ).toEqual([
      "Because of Deal Licences for 2027 (archived since)",
      "Because of Sales Contract from 15 Jan 2026 (archived since)",
    ]);
    expect(within(history).queryByRole("link", { name: /Licences for 2027/ })).toBeNull();
    expect(within(history).queryByRole("link", { name: /Sales Contract/ })).toBeNull();
  });
});

describe("Contracts", () => {
  const LICENCE = { id: "99999999-9999-4999-8999-999999999991", name: "Licence", price: 49_900 };
  const SUPPORT = {
    id: "99999999-9999-4999-8999-999999999992",
    name: "Support plan",
    price: 12_000,
  };
  const ada = { id: ADA.id, displayName: ADA.displayName, deactivated: false };

  const contract = (overrides: Partial<SalesContract>): SalesContract => ({
    id: crypto.randomUUID(),
    company: { id: COMPANY.id, name: COMPANY.name },
    kind: "sales",
    term: "ongoing",
    startDate: "2025-03-01",
    endDate: null,
    runsUntil: null,
    running: true,
    deal: null,
    lines: [
      {
        product: { id: LICENCE.id, name: "Licence", retired: false },
        quantity: 2,
        price: 49_900,
        amount: 99_800,
      },
    ],
    discount: null,
    currency: "EUR",
    subtotal: 99_800,
    discountAmount: 0,
    total: 99_800,
    createdBy: ada,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
    ...overrides,
  });

  function mockCompany(
    contracts: Contract[],
    handlers: Record<string, Handler> = {},
    me: Response = Response.json(session()),
  ): void {
    mockApi({
      "GET /api/auth/me": () => me.clone(),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [CONTACT_PERSON], total: 1 }),
      [`GET /api/companies/${COMPANY.id}/contracts`]: () =>
        Response.json({ items: contracts, total: contracts.length } satisfies ContractPage),
      "GET /api/products": () =>
        Response.json({
          currency: "EUR",
          items: [LICENCE, SUPPORT].map((p) => ({ ...p, retired: false, version: 1 })),
        }),
      ...handlers,
    });
  }

  /** Opens the Company's Contracts tab. */
  async function contractsTab(): Promise<void> {
    renderAt(`/companies/${COMPANY.id}`);
    await userEvent.setup().click(await screen.findByRole("tab", { name: "Contracts" }));
  }

  /** The listed Contract whose heading this is. */
  const listed = async (heading: string): Promise<HTMLElement> => {
    const found = await screen.findByRole("heading", { name: heading });
    const item = found.closest("li");
    if (item === null) throw new Error(`${heading} is not listed`);
    return item;
  };

  it("lists a Company's Contracts, running and ended, with their dates, lines and totals", async () => {
    mockCompany([
      contract({
        term: "one-time",
        startDate: "2026-08-31",
        runsUntil: "2027-02-27",
        discount: { kind: "percent", value: 10 },
        discountAmount: 9_980,
        total: 89_820,
      }),
      contract({
        startDate: "2024-01-15",
        endDate: "2026-06-30",
        running: false,
        lines: [],
        subtotal: 0,
        total: 0,
      }),
    ]);
    await contractsTab();

    const once = await listed("One-time sales Contract from 31 Aug 2026");
    expect(once.textContent).toContain("Running");
    expect(once.textContent).toContain("runs until 27 Feb 2027");
    expect(once.textContent).toContain("Licence × 2");
    expect(within(once).getByText("€898.20")).toBeDefined();

    const ended = await listed("Ongoing sales Contract from 15 Jan 2024");
    expect(ended.textContent).toContain("Ended 30 Jun 2026");
    expect(within(ended).getByText("€0.00")).toBeDefined();
    // An ended Contract can't be changed.
    expect(within(ended).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(once).getByRole("button", { name: "Edit" })).toBeDefined();
  });

  it("says when a Company has no Contracts", async () => {
    mockCompany([]);
    await contractsTab();
    expect(await screen.findByText("No Contracts yet.")).toBeDefined();
  });

  it("enters a one-time sales Contract with a Discount, showing the total as the User types", async () => {
    mockCompany([], {
      [`POST /api/companies/${COMPANY.id}/contracts`]: () =>
        Response.json(contract({}), { status: 201 }),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Enter contract" }));
    const dialog = screen.getByRole("dialog", { name: "Enter contract" });

    await user.click(within(dialog).getByRole("button", { name: "Enter contract" }));
    expect(within(dialog).getByText("Choose the day it started.")).toBeDefined();
    expect(within(dialog).getByText("Choose a Product.")).toBeDefined();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    await user.selectOptions(within(dialog).getByLabelText("Term"), "One-time");
    fireEvent.change(within(dialog).getByLabelText("Start date *"), {
      target: { value: "2026-08-31" },
    });
    await within(dialog).findByRole("option", { name: "Licence (€499.00)" });
    await user.selectOptions(within(dialog).getByLabelText("Product 1"), "Licence (€499.00)");
    await user.clear(within(dialog).getByLabelText("Quantity 1"));
    await user.type(within(dialog).getByLabelText("Quantity 1"), "2");
    await user.selectOptions(within(dialog).getByLabelText("Discount"), "Percentage");
    await user.type(within(dialog).getByLabelText("Discount %"), "10");
    const totals = within(dialog).getByRole("group", { name: "Total" });
    expect(totals.textContent).toContain("Subtotal€998.00");
    expect(totals.textContent).toContain("Total€898.20");

    await user.click(within(dialog).getByRole("button", { name: "Enter contract" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      kind: "sales",
      term: "one-time",
      startDate: "2026-08-31",
      lines: [{ productId: LICENCE.id, quantity: 2 }],
      discount: { kind: "percent", value: 10 },
    });
  });

  it("ends an ongoing Contract by removing its last line, telling the User so", async () => {
    const running = contract({ version: 3 });
    mockCompany([running], {
      [`PATCH /api/contracts/${running.id}`]: () =>
        Response.json(contract({ version: 4, endDate: "2026-12-09", running: false })),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Ongoing sales Contract from 1 Mar 2025")).getByRole("button", {
        name: "Edit",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Contract" });
    // The term is never changed.
    expect(within(dialog).queryByLabelText("Term")).toBeNull();
    expect(within(dialog).getByLabelText<HTMLInputElement>("Start date *").value).toBe(
      "2025-03-01",
    );

    await user.click(within(dialog).getByRole("button", { name: "Remove line 1" }));
    expect(
      within(dialog).getByText("Saving with no Products ends this Contract today."),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      version: 3,
      startDate: "2025-03-01",
      lines: [],
      discount: null,
    });
  });

  it("keeps a one-time Contract's last line", async () => {
    const once = contract({ term: "one-time", runsUntil: "2026-02-28" });
    mockCompany([once]);
    await contractsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("One-time sales Contract from 1 Mar 2025")).getByRole("button", {
        name: "Edit",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Contract" });
    await user.click(within(dialog).getByRole("button", { name: "Remove line 1" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(
      within(dialog).getByText("A one-time Contract keeps at least one Product."),
    ).toBeDefined();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("shows a Member who doesn't own the Company its Contracts, read-only", async () => {
    mockCompany([contract({})], {}, Response.json(session({ ...ADA, role: "member" })));
    await contractsTab();

    const item = await listed("Ongoing sales Contract from 1 Mar 2025");
    expect(within(item).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(item).getByRole("button", { name: "History" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Enter contract" })).toBeNull();
    expect(
      screen.getByText("Only this Company's Owners and Admins can enter and change its Contracts."),
    ).toBeDefined();
  });

  it("lets a Member who owns the Company enter and edit them", async () => {
    mockCompany(
      [contract({})],
      {},
      Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
    );
    await contractsTab();

    const item = await listed("Ongoing sales Contract from 1 Mar 2025");
    expect(within(item).getByRole("button", { name: "Edit" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Enter contract" })).toBeDefined();
  });

  it("names the Deal a Contract was won from, and shows that Deal's History", async () => {
    const dealId = "77777777-7777-4777-8777-777777777771";
    const item = contract({ deal: { id: dealId, title: "Licences for 2027" } });
    mockCompany([item], {
      [`GET /api/deals/${dealId}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T00:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: { deals: {}, contracts: {} },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "edited",
              at: "2026-12-09T10:00:00.000Z",
              author: ada,
              changes: [{ field: "state", old: "open", new: "won" }],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: null,
            },
          ],
        } satisfies HistoryPage),
    });
    await contractsTab();
    const listedItem = await listed("Ongoing sales Contract from 1 Mar 2025");
    expect(listedItem.textContent).toContain("Won from the Deal Licences for 2027");

    await userEvent.setup().click(within(listedItem).getByRole("button", { name: "Deal history" }));

    const rows = (await within(listedItem).findAllByRole("row")).map((row) => row.textContent);
    expect(rows).toContain("StateOpenWon");
  });

  it("shows a Contract's History, with dates, terms and Discounts in words", async () => {
    const item = contract({});
    mockCompany([item], {
      [`GET /api/contracts/${item.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T00:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: { deals: {}, contracts: {} },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "created",
              at: "2026-12-09T10:00:00.000Z",
              author: ada,
              changes: [
                { field: "kind", old: null, new: "sales" },
                { field: "term", old: null, new: "one-time" },
                { field: "startDate", old: null, new: "2026-08-31" },
                { field: "runsUntil", old: null, new: "2027-02-27" },
                { field: "discount", old: null, new: "500" },
                { field: "lines", old: null, new: "Licence × 2" },
              ],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: null,
            },
          ],
        } satisfies HistoryPage),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Ongoing sales Contract from 1 Mar 2025")).getByRole("button", {
        name: "History",
      }),
    );

    const rows = (await screen.findAllByRole("row")).map((row) => row.textContent);
    expect(rows).toContain("Kind–Sales");
    expect(rows).toContain("Term–One-time");
    expect(rows).toContain("Start date–31 Aug 2026");
    expect(rows).toContain("Runs until–27 Feb 2027");
    expect(rows).toContain("Discount–€5.00");
    expect(rows).toContain("Product–Licence × 2");
  });

  describe("supplier Contracts and the Supply picker", () => {
    const PAPER: Supply = {
      id: "88888888-8888-4888-8888-888888888881",
      name: "Printer paper",
      otherNames: ["A4 paper"],
      unit: "box",
      version: 1,
    };
    const TONER: Supply = {
      id: "88888888-8888-4888-8888-888888888882",
      name: "Toner",
      otherNames: [],
      unit: "piece",
      version: 2,
    };

    const supplierContract = (overrides: Partial<SupplierContract> = {}): SupplierContract => ({
      ...contract({}),
      kind: "supplier",
      lines: [
        {
          supply: { id: PAPER.id, name: PAPER.name, unit: PAPER.unit },
          quantity: 10,
          price: 450,
          amount: 4_500,
        },
      ],
      subtotal: 4_500,
      total: 4_500,
      ...overrides,
    });

    /** The Supplies whose names contain the search, as the API finds them. */
    const findSupplies = (supplies: Supply[]) => (url: URL) => {
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      const items = supplies.filter((s) =>
        [s.name, ...s.otherNames].some((name) => name.toLowerCase().includes(search)),
      );
      return Response.json({ items, total: items.length } satisfies SupplyPage);
    };

    /** Opens the form for a new supplier Contract. */
    async function enterSupplierContract(): Promise<HTMLElement> {
      await contractsTab();
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Enter contract" }));
      const dialog = screen.getByRole("dialog", { name: "Enter contract" });
      await user.selectOptions(within(dialog).getByLabelText("Kind"), "Supplier");
      fireEvent.change(within(dialog).getByLabelText("Start date *"), {
        target: { value: "2026-01-01" },
      });
      return dialog;
    }

    it("lists a supplier Contract with its Supplies, units and prices", async () => {
      mockCompany([supplierContract()]);
      await contractsTab();

      const item = await listed("Ongoing supplier Contract from 1 Mar 2025");
      expect(item.textContent).toContain("Printer paper × 10 box at €4.50");
      expect(within(item).getByRole("link", { name: "Printer paper" }).getAttribute("href")).toBe(
        `/supplies/${PAPER.id}`,
      );
      expect(within(item).getByText("€45.00")).toBeDefined();
    });

    it("enters a supplier Contract, finding a Supply by another of its names", async () => {
      mockCompany([], {
        "GET /api/supplies": findSupplies([PAPER, TONER]),
        [`POST /api/companies/${COMPANY.id}/contracts`]: () =>
          Response.json(supplierContract(), { status: 201 }),
      });
      const dialog = await enterSupplierContract();
      const user = userEvent.setup();
      expect(within(dialog).getByText("Supplier Contract with Acme GmbH")).toBeDefined();

      await user.click(within(dialog).getByRole("button", { name: "Enter contract" }));
      expect(within(dialog).getByText("Choose a Supply.")).toBeDefined();
      expect(within(dialog).getByText("Enter the agreed price")).toBeDefined();

      await user.type(within(dialog).getByLabelText("Supply 1"), "a4");
      await user.click(
        await within(dialog).findByRole("button", { name: /^Printer paper \(box\)/ }),
      );
      expect(within(dialog).getByText("Printer paper (box)")).toBeDefined();
      await user.clear(within(dialog).getByLabelText("Quantity 1"));
      await user.type(within(dialog).getByLabelText("Quantity 1"), "10");
      await user.type(within(dialog).getByLabelText("Price 1"), "4.50");
      const totals = within(dialog).getByRole("group", { name: "Total" });
      expect(totals.textContent).toContain("Total€45.00");

      await user.click(within(dialog).getByRole("button", { name: "Enter contract" }));
      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        kind: "supplier",
        term: "ongoing",
        startDate: "2026-01-01",
        lines: [{ supplyId: PAPER.id, quantity: 10, price: 450 }],
        discount: null,
      });
    });

    it("adds a new Supply from the picker and puts it on the line", async () => {
      const STAPLES: Supply = {
        id: "88888888-8888-4888-8888-888888888883",
        name: "Staples",
        otherNames: [],
        unit: "pack",
        version: 1,
      };
      mockCompany([], {
        "GET /api/supplies": findSupplies([PAPER, TONER]),
        "POST /api/supplies": () => Response.json(STAPLES, { status: 201 }),
      });
      const dialog = await enterSupplierContract();
      const user = userEvent.setup();

      await user.type(within(dialog).getByLabelText("Supply 1"), "Staples");
      await user.click(await within(dialog).findByRole("button", { name: "Add Supply" }));
      await user.click(within(dialog).getByRole("button", { name: "Save Supply" }));
      expect(within(dialog).getByText("Enter its unit, such as piece or kg.")).toBeDefined();
      await user.type(within(dialog).getByLabelText("Unit of Staples"), "pack");
      await user.click(within(dialog).getByRole("button", { name: "Save Supply" }));

      expect(await within(dialog).findByText("Staples (pack)")).toBeDefined();
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        name: "Staples",
        unit: "pack",
      });
    });

    it("adds what was typed as another name of a Supply and puts that Supply on the line", async () => {
      mockCompany([], {
        "GET /api/supplies": findSupplies([PAPER, TONER]),
        [`PATCH /api/supplies/${TONER.id}`]: () =>
          Response.json({ ...TONER, otherNames: ["Ink"], version: 3 }),
      });
      const dialog = await enterSupplierContract();
      const user = userEvent.setup();

      await user.type(within(dialog).getByLabelText("Supply 1"), "Ink");
      await user.click(await within(dialog).findByRole("button", { name: "Add as another name" }));
      await user.type(within(dialog).getByLabelText("Another name of"), "ton");
      await user.click(await within(dialog).findByRole("button", { name: "Add “Ink” to Toner" }));

      expect(await within(dialog).findByText("Toner (piece)")).toBeDefined();
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        version: 2,
        addNames: ["Ink"],
      });
    });

    it("shows why a name can't be added", async () => {
      mockCompany([], {
        "GET /api/supplies": findSupplies([TONER]),
        "POST /api/supplies": () =>
          problem("duplicate", {
            detail: "A4 paper is already a name of Printer paper.",
            errors: [{ path: "/name", message: "A4 paper is already a name of Printer paper." }],
          }),
      });
      const dialog = await enterSupplierContract();
      const user = userEvent.setup();

      await user.type(within(dialog).getByLabelText("Supply 1"), "A4 paper");
      await user.click(await within(dialog).findByRole("button", { name: "Add Supply" }));
      await user.type(within(dialog).getByLabelText("Unit of A4 paper"), "box");
      await user.click(within(dialog).getByRole("button", { name: "Save Supply" }));

      expect(
        await within(dialog).findByText("A4 paper is already a name of Printer paper."),
      ).toBeDefined();
    });

    it("changes a Supply's price on a running Contract", async () => {
      const running = supplierContract({ version: 4 });
      mockCompany([running], {
        "GET /api/supplies": findSupplies([PAPER, TONER]),
        [`PATCH /api/contracts/${running.id}`]: () =>
          Response.json(supplierContract({ version: 5 })),
      });
      await contractsTab();
      const user = userEvent.setup();
      await user.click(
        within(await listed("Ongoing supplier Contract from 1 Mar 2025")).getByRole("button", {
          name: "Edit",
        }),
      );
      const dialog = screen.getByRole("dialog", { name: "Edit Contract" });
      expect(within(dialog).getByText("Printer paper (box)")).toBeDefined();
      await user.clear(within(dialog).getByLabelText("Price 1"));
      await user.type(within(dialog).getByLabelText("Price 1"), "4.80");
      await user.click(within(dialog).getByRole("button", { name: "Save" }));

      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        version: 4,
        startDate: "2025-03-01",
        lines: [{ supplyId: PAPER.id, quantity: 10, price: 480 }],
        discount: null,
      });
    });

    it("shows a supplier Contract's History, with Supplies and their prices", async () => {
      const item = supplierContract();
      mockCompany([item], {
        [`GET /api/contracts/${item.id}/history`]: () =>
          Response.json({
            startsAt: "2026-12-01T00:00:00.000Z",
            total: 1,
            companyNames: {},
            causes: { deals: {}, contracts: {} },
            items: [
              {
                id: crypto.randomUUID(),
                kind: "edited",
                at: "2026-12-09T10:00:00.000Z",
                author: ada,
                changes: [
                  {
                    field: "supplies",
                    old: "Printer paper × 10 at 450",
                    new: "Printer paper × 10 at 480",
                  },
                ],
                note: null,
                alongWithCompany: null,
                contactPersons: [],
                cause: null,
              },
            ],
          } satisfies HistoryPage),
      });
      await contractsTab();
      await userEvent.setup().click(
        within(await listed("Ongoing supplier Contract from 1 Mar 2025")).getByRole("button", {
          name: "History",
        }),
      );

      const rows = (await screen.findAllByRole("row")).map((row) => row.textContent);
      expect(rows).toContain("SupplyPrinter paper × 10 at €4.50Printer paper × 10 at €4.80");
    });
  });

  it("shows the CRM as the author of a Relationship change, with a link to the Contract behind it", async () => {
    const ranOut = contract({
      term: "one-time",
      startDate: "2026-01-15",
      runsUntil: "2027-01-14",
      running: false,
    });
    const older = contract({ startDate: "2024-01-15" });
    mockCompany([ranOut, older], {
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T12:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: {
            deals: {},
            contracts: { [ranOut.id]: { kind: "sales", startDate: "2026-01-15", archived: false } },
          },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "edited",
              at: "2027-01-15T00:30:00.000Z",
              author: null,
              changes: [
                { field: "relationships", old: "customer", new: null },
                { field: "relationships", old: null, new: "former-customer" },
              ],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: { kind: "contract", id: ranOut.id },
            },
          ],
        } satisfies HistoryPage),
    });
    renderAt(`/companies/${COMPANY.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(await within(history).findByRole("heading", { name: "Edited by CRM" })).toBeDefined();
    expect(within(history).getByText(/Because of/).textContent).toBe(
      "Because of Sales Contract from 15 Jan 2026",
    );
    await user.click(
      within(history).getByRole("link", { name: "Sales Contract from 15 Jan 2026" }),
    );

    expect(await screen.findByRole("tab", { name: "Contracts", selected: true })).toBeDefined();
    const shown = await listed("One-time sales Contract from 15 Jan 2026");
    expect(shown.getAttribute("aria-current")).toBe("true");
    expect(
      (await listed("Ongoing sales Contract from 15 Jan 2024")).getAttribute("aria-current"),
    ).toBe(null);
  });

  it("shows the CRM recording that a Relationship set by hand now follows from the Contract behind it", async () => {
    const running = contract({ startDate: "2026-01-15" });
    mockCompany([running], {
      [`GET /api/companies/${COMPANY.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T12:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: {
            deals: {},
            contracts: {
              [running.id]: { kind: "sales", startDate: "2026-01-15", archived: false },
            },
          },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "edited",
              at: "2026-12-09T14:00:00.000Z",
              author: null,
              changes: [{ field: "relationshipsSetByHand", old: "customer", new: null }],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: { kind: "contract", id: running.id },
            },
          ],
        } satisfies HistoryPage),
    });
    renderAt(`/companies/${COMPANY.id}`);
    await userEvent.setup().click(await screen.findByRole("tab", { name: "History" }));

    const history = await screen.findByRole("tabpanel", { name: "History" });
    expect(await within(history).findByRole("heading", { name: "Edited by CRM" })).toBeDefined();
    expect(within(history).getByText(/Because of/).textContent).toBe(
      "Because of Sales Contract from 15 Jan 2026",
    );
    const rows = within(history)
      .getAllByRole("row")
      .map((row) => row.textContent);
    expect(rows).toContain("Relationship set by handCustomer–");
  });

  const partnership = (overrides: Partial<PartnershipContract> = {}): PartnershipContract => ({
    id: crypto.randomUUID(),
    company: { id: COMPANY.id, name: COMPANY.name },
    kind: "partnership",
    startDate: "2026-02-01",
    endDate: null,
    running: true,
    about: "Joint stand at the trade fair",
    accomplishes: "Leads from their visitors",
    createdBy: ada,
    createdAt: "2026-12-02T09:05:00.000Z",
    updatedAt: "2026-12-02T09:05:00.000Z",
    version: 1,
    ...overrides,
  });

  it("lists partnership Contracts with what they are about and accomplish, and no total", async () => {
    mockCompany([
      partnership(),
      partnership({ startDate: "2025-05-01", endDate: "2026-06-30", running: false }),
    ]);
    await contractsTab();

    const running = await listed("Partnership Contract from 1 Feb 2026");
    expect(running.textContent).toContain("Running");
    expect(running.textContent).toContain("About: Joint stand at the trade fair");
    expect(running.textContent).toContain("Accomplishes: Leads from their visitors");
    expect(running.textContent).not.toContain("€");
    expect(within(running).getByRole("button", { name: "Edit" })).toBeDefined();
    expect(within(running).getByRole("button", { name: "End" })).toBeDefined();

    const ended = await listed("Partnership Contract from 1 May 2025");
    expect(ended.textContent).toContain("Ended 30 Jun 2026");
    expect(within(ended).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(ended).queryByRole("button", { name: "End" })).toBeNull();
  });

  it("enters a partnership Contract, saying what it is about and what it accomplishes", async () => {
    mockCompany([], {
      [`POST /api/companies/${COMPANY.id}/contracts`]: () =>
        Response.json(partnership(), { status: 201 }),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Enter contract" }));
    const dialog = screen.getByRole("dialog", { name: "Enter contract" });
    await user.selectOptions(within(dialog).getByLabelText("Kind"), "Partnership");
    // A partnership has no term, Products or Discount.
    expect(within(dialog).queryByLabelText("Term")).toBeNull();
    expect(within(dialog).queryByLabelText("Discount")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Enter contract" }));
    expect(within(dialog).getByText("Choose the day it started.")).toBeDefined();
    expect(within(dialog).getByText("Say what the partnership is about.")).toBeDefined();
    expect(within(dialog).getByText("Say what the partnership accomplishes.")).toBeDefined();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    fireEvent.change(within(dialog).getByLabelText("Start date *"), {
      target: { value: "2026-02-01" },
    });
    await user.type(within(dialog).getByLabelText("About"), "Joint stand at the trade fair");
    await user.type(within(dialog).getByLabelText("Accomplishes"), "Leads from their visitors");
    await user.click(within(dialog).getByRole("button", { name: "Enter contract" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      kind: "partnership",
      startDate: "2026-02-01",
      about: "Joint stand at the trade fair",
      accomplishes: "Leads from their visitors",
    });
  });

  it("edits a partnership Contract's texts", async () => {
    const running = partnership({ version: 2 });
    mockCompany([running], {
      [`PATCH /api/contracts/${running.id}`]: () =>
        Response.json(partnership({ version: 3, accomplishes: "Twice the leads" })),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Partnership Contract from 1 Feb 2026")).getByRole("button", {
        name: "Edit",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Contract" });
    expect(within(dialog).queryByLabelText("Kind")).toBeNull();
    await user.clear(within(dialog).getByLabelText("Accomplishes"));
    await user.type(within(dialog).getByLabelText("Accomplishes"), "Twice the leads");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      version: 2,
      startDate: "2026-02-01",
      about: "Joint stand at the trade fair",
      accomplishes: "Twice the leads",
    });
  });

  it("ends a partnership Contract on a day no earlier than its start", async () => {
    const running = partnership({ version: 2 });
    mockCompany([running], {
      [`POST /api/contracts/${running.id}/end`]: () =>
        Response.json(partnership({ version: 3, endDate: "2026-12-01", running: false })),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Partnership Contract from 1 Feb 2026")).getByRole("button", {
        name: "End",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "End Contract" });
    expect(dialog.textContent).toContain("Joint stand at the trade fair stops making");

    fireEvent.change(within(dialog).getByLabelText("End date *"), {
      target: { value: "2026-01-31" },
    });
    await user.click(within(dialog).getByRole("button", { name: "End contract" }));
    expect(within(dialog).getByText("It can't end before it starts (1 Feb 2026).")).toBeDefined();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    fireEvent.change(within(dialog).getByLabelText("End date *"), {
      target: { value: "2026-12-01" },
    });
    await user.click(within(dialog).getByRole("button", { name: "End contract" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      version: 2,
      endDate: "2026-12-01",
    });
  });

  it("shows the API's refusal of an end date at the field", async () => {
    const running = partnership();
    mockCompany([running], {
      [`POST /api/contracts/${running.id}/end`]: () =>
        problem("invalid-request", {
          errors: [{ path: "/endDate", message: "It can't end later than today." }],
        }),
    });
    await contractsTab();
    const user = userEvent.setup();
    await user.click(
      within(await listed("Partnership Contract from 1 Feb 2026")).getByRole("button", {
        name: "End",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "End Contract" });
    fireEvent.change(within(dialog).getByLabelText("End date *"), {
      target: { value: "2027-01-01" },
    });
    await user.click(within(dialog).getByRole("button", { name: "End contract" }));
    expect(await within(dialog).findByText("It can't end later than today.")).toBeDefined();
  });

  it("doesn't offer a Member who doesn't own the Company to end a partnership Contract", async () => {
    mockCompany([partnership()], {}, Response.json(session({ ...ADA, role: "member" })));
    await contractsTab();

    const item = await listed("Partnership Contract from 1 Feb 2026");
    expect(item.textContent).toContain("About: Joint stand at the trade fair");
    expect(within(item).queryByRole("button", { name: "End" })).toBeNull();
    expect(within(item).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("shows a partnership Contract's History in words", async () => {
    const item = partnership();
    mockCompany([item], {
      [`GET /api/contracts/${item.id}/history`]: () =>
        Response.json({
          startsAt: "2026-12-01T00:00:00.000Z",
          total: 1,
          companyNames: {},
          causes: { deals: {}, contracts: {} },
          items: [
            {
              id: crypto.randomUUID(),
              kind: "created",
              at: "2026-12-09T10:00:00.000Z",
              author: ada,
              changes: [
                { field: "kind", old: null, new: "partnership" },
                { field: "about", old: null, new: "Fairs" },
                { field: "accomplishes", old: null, new: "Leads" },
              ],
              note: null,
              alongWithCompany: null,
              contactPersons: [],
              cause: null,
            },
          ],
        } satisfies HistoryPage),
    });
    await contractsTab();
    await userEvent.setup().click(
      within(await listed("Partnership Contract from 1 Feb 2026")).getByRole("button", {
        name: "History",
      }),
    );

    const rows = (await screen.findAllByRole("row")).map((row) => row.textContent);
    expect(rows).toContain("Kind–Partnership");
    expect(rows).toContain("About–Fairs");
    expect(rows).toContain("Accomplishes–Leads");
  });

  describe("archiving", () => {
    it("lets an Owner archive a Contract, with an optional note and the loaded version", async () => {
      const item = contract({ version: 2 });
      mockCompany(
        [item],
        { [`POST /api/contracts/${item.id}/archive`]: () => new Response(null, { status: 204 }) },
        Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
      );
      await contractsTab();
      const user = userEvent.setup();

      await user.click(
        within(await listed("Ongoing sales Contract from 1 Mar 2025")).getByRole("button", {
          name: "Archive",
        }),
      );
      const dialog = screen.getByRole("dialog", { name: "Archive this Contract?" });
      expect(dialog.textContent).toContain("no longer counts for Acme GmbH's Relationships");
      await user.type(
        within(dialog).getByRole("textbox", { name: "Note (optional)" }),
        "Entered twice.",
      );
      await user.click(within(dialog).getByRole("button", { name: "Archive" }));

      await vi.waitFor(() => {
        expect(calls.find((c) => c.method === "POST")).toMatchObject({
          path: `/api/contracts/${item.id}/archive`,
          body: { version: 2, note: "Entered twice." },
        });
      });
      await vi.waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    });

    it("offers a Member who isn't an Owner no Archive", async () => {
      mockCompany([contract({})], {}, Response.json(session({ ...ADA, role: "member" })));
      await contractsTab();
      const item = await listed("Ongoing sales Contract from 1 Mar 2025");
      expect(within(item).queryByRole("button", { name: "Archive" })).toBeNull();
    });
  });
});

describe("header search", () => {
  const companyResult = (id: string, title: string): SearchResult => ({
    kind: "company",
    id,
    title,
    company: null,
    state: null,
  });
  const INITECH = companyResult(COMPANY.id, "Initech");
  const DROPDOWN: SearchDropdown = {
    shortcuts: [],
    groups: [
      {
        kind: "company",
        total: 7,
        results: [
          INITECH,
          companyResult("44444444-4444-4444-8444-444444444444", "Initech Systems"),
          companyResult("55555555-5555-4555-8555-555555555555", "Big Initech"),
        ],
      },
    ],
  };
  const searches = () => calls.filter((c) => c.path === "/api/search").map((c) => c.search);

  beforeEach(() => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      // The dropdown without a kind; the results page with one.
      "GET /api/search": (url) =>
        Response.json(
          url.searchParams.has("type")
            ? { items: [INITECH], total: 1, kinds: [{ kind: "company", total: 1 }] }
            : DROPDOWN,
        ),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json({ ...COMPANY, name: "Initech" }),
      "GET /api/users": () => Response.json({ items: [] }),
      [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
    });
  });

  async function searchBox(): Promise<HTMLElement> {
    return screen.findByRole("combobox", { name: "Search" });
  }

  it("searches once the User stops typing, from 2 characters", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "i");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(searches()).toEqual([]);

    await user.type(screen.getByRole("combobox", { name: "Search" }), "ni");
    const group = await screen.findByRole("group", { name: "Companies" });
    expect(searches()).toEqual(["?q=ini"]);
    expect(
      within(group)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Initech", "Initech Systems", "Big Initech"]);
    expect(within(group).getByText("See all 7")).toBeDefined();
  });

  it("opens with / and with Ctrl+K", async () => {
    renderAt("/");
    const box = await searchBox();
    const user = userEvent.setup();
    await user.keyboard("/");
    expect(document.activeElement).toBe(box);
    expect((box as HTMLInputElement).value).toBe("");

    box.blur();
    await user.keyboard("{Control>}k{/Control}");
    expect(document.activeElement).toBe(box);
  });

  it("leaves / alone while the User types in another field", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    const name = screen.getByLabelText("Name *");
    await user.type(name, "A/B");
    expect((name as HTMLInputElement).value).toBe("A/B");
    expect(document.activeElement).toBe(name);
  });

  it("opens a Company with the arrow keys and Enter", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ini");
    await screen.findByRole("group", { name: "Companies" });

    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(screen.getByRole("option", { name: "Initech" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Initech" })).toBeDefined();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("opens a Company when it is clicked", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ini");
    await user.click(await screen.findByRole("option", { name: "Initech" }));
    expect(await screen.findByRole("heading", { name: "Initech" })).toBeDefined();
  });

  it("closes with Esc", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ini");
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("opens a User's Interactions, a Deactivated User marked", async () => {
    const BEN = { id: "77777777-7777-4777-8777-777777777777", displayName: "Ben Bauer" };
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/search": () =>
        Response.json({
          shortcuts: [],
          groups: [
            {
              kind: "user",
              total: 1,
              results: [
                {
                  kind: "user",
                  id: BEN.id,
                  title: BEN.displayName,
                  company: null,
                  state: "deactivated",
                },
              ],
            },
          ],
        } satisfies SearchDropdown),
      "GET /api/users": () =>
        Response.json({
          items: [
            { id: ADA.id, displayName: ADA.displayName, deactivated: false },
            { ...BEN, deactivated: true },
          ],
        }),
      [`GET /api/users/${BEN.id}/interactions`]: () => Response.json({ items: [], total: 0 }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ben");
    const group = await screen.findByRole("group", { name: "Users" });
    const option = within(group).getByRole("option", { name: "Ben Bauer Deactivated" });

    await user.click(option);
    expect(await screen.findByRole("heading", { name: "Ben Bauer's Interactions" })).toBeDefined();
    expect(calls.some((c) => c.path === `/api/users/${BEN.id}/interactions`)).toBe(true);
  });

  describe("Follow-ups", () => {
    const followUp = (overrides: Partial<FollowUp>): FollowUp => ({
      id: crypto.randomUUID(),
      company: { id: COMPANY.id, name: COMPANY.name },
      contactPersons: [],
      users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
      description: "Send the Angebot",
      dueDate: "2026-12-10",
      interaction: null,
      createdBy: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
      done: null,
      createdAt: "2026-12-02T09:05:00.000Z",
      updatedAt: "2026-12-02T09:05:00.000Z",
      version: 1,
      ...overrides,
    });
    const OPEN = followUp({ description: "Send the Angebot" });
    const DONE = followUp({
      description: "Call about the Angebot",
      dueDate: "2026-12-01",
      done: {
        by: { id: ADA.id, displayName: ADA.displayName, deactivated: false },
        at: "2026-12-02T10:00:00.000Z",
      },
    });
    const asResult = (f: FollowUp): SearchResult => ({
      kind: "follow-up",
      id: f.id,
      title: f.description,
      company: f.company,
      state: f.done === null ? null : "done",
      dueDate: f.dueDate,
    });

    beforeEach(() => {
      mockApi({
        "GET /api/companies": () => Response.json({ items: [], total: 0 }),
        "GET /api/search": () =>
          Response.json({
            shortcuts: [],
            groups: [{ kind: "follow-up", total: 2, results: [asResult(OPEN), asResult(DONE)] }],
          } satisfies SearchDropdown),
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/follow-ups`]: (url) =>
          Response.json({
            items: url.searchParams.get("includeDone") === "true" ? [DONE, OPEN] : [OPEN],
            total: url.searchParams.get("includeDone") === "true" ? 2 : 1,
          }),
      });
    });

    it("shows each with its Company and due day, Done ones marked", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "angebot");
      const group = await screen.findByRole("group", { name: "Follow-ups" });
      const [open, done] = within(group).getAllByRole("option");
      expect(open?.textContent).toContain("Send the Angebot");
      expect(open?.textContent).toContain("Acme GmbH");
      expect(open?.textContent).toContain("10 Dec 2026");
      expect(open?.textContent).not.toContain("Done");
      expect(done?.textContent).toContain("Call about the Angebot");
      expect(done?.textContent).toContain("Done");
      expect(within(group).getByText("See all 2")).toBeDefined();
    });

    it("opens one on its Company's page, scrolled to and marked", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "angebot");
      const group = await screen.findByRole("group", { name: "Follow-ups" });
      const done = within(group).getAllByRole("option")[1];
      if (done === undefined) throw new Error("The Done one is not listed");
      await user.click(done);

      expect(await screen.findByRole("tab", { name: "Follow-ups", selected: true })).toBeDefined();
      const heading = await screen.findByRole("heading", { name: "Call about the Angebot" });
      const item = heading.closest("li");
      expect(item?.getAttribute("aria-current")).toBe("true");
      await vi.waitFor(() => {
        expect(scrolled).toEqual([item]);
      });
    });
  });

  describe("Interactions", () => {
    const SOUGHT = "77777777-7777-4777-8777-777777777777";
    const MISSING = "77777777-7777-4777-8777-999999999999";
    const RESULT: SearchResult = {
      kind: "interaction",
      id: SOUGHT,
      title: "…then agreed to send the updated Angebot by Friday…",
      company: { id: COMPANY.id, name: "Acme GmbH" },
      state: null,
      interactionKind: "meeting",
      direction: "incoming",
      happenedAt: "2026-12-03T13:30:00.000Z",
      contactPersons: [
        { id: CONTACT_PERSON.id, firstName: "Ada", lastName: "Lovelace" },
        { id: "88888888-8888-4888-8888-888888888888", firstName: "Tom", lastName: "Meier" },
      ],
    };
    const listed = (id: string, summary: string): Interaction => ({
      id,
      company: { id: COMPANY.id, name: COMPANY.name },
      contactPersons: [],
      users: [{ id: ADA.id, displayName: ADA.displayName, deactivated: false }],
      kind: "call",
      direction: "outgoing",
      outcome: "reached",
      happenedAt: "2026-12-02T09:00:00.000Z",
      summary,
      unanswered: false,
      markedAnswered: false,
      createdAt: "2026-12-02T09:05:00.000Z",
      updatedAt: "2026-12-02T09:05:00.000Z",
      version: 1,
    });
    /** 50 newer Interactions on the first page; the one sought is on the second. */
    const FIRST_PAGE = Array.from({ length: 50 }, (_, index) =>
      listed(
        `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`,
        `Newer ${String(index)}`,
      ),
    );

    beforeEach(() => {
      mockApi({
        "GET /api/companies": () => Response.json({ items: [], total: 0 }),
        "GET /api/search": () =>
          Response.json({
            shortcuts: [],
            groups: [{ kind: "interaction", total: 1, results: [RESULT] }],
          }),
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [], total: 0 }),
        [`GET /api/companies/${COMPANY.id}/interactions`]: (url) =>
          Response.json(
            url.searchParams.get("offset") === "0"
              ? { items: FIRST_PAGE, total: 52 }
              : { items: [listed(SOUGHT, "The one sought"), listed(MISSING, "Older")], total: 52 },
          ),
      });
    });

    it("shows kind, direction, date, Company, Contact persons and the matched part", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "angebot");
      const group = await screen.findByRole("group", { name: "Interactions" });
      const option = within(group).getByRole("option");
      expect(within(option).getByText(RESULT.title)).toBeDefined();
      // Shown in the viewer's local time (the tests view from Berlin).
      expect(
        within(option).getByText(
          "Meeting · Incoming · 3 Dec 2026, 14:30 · Acme GmbH · Ada Lovelace, Tom Meier",
        ),
      ).toBeDefined();
    });

    it("opens its Company's page scrolled to it and marked, loading older pages", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "angebot");
      await user.click(await screen.findByRole("option"));

      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      const sought = await within(panel).findByText("The one sought");
      const item = sought.closest("li");
      expect(item?.getAttribute("aria-current")).toBe("true");
      expect(
        calls
          .filter((c) => c.path === `/api/companies/${COMPANY.id}/interactions`)
          .map((c) => c.search),
      ).toEqual(["?limit=50&offset=0", "?limit=50&offset=50"]);
      await vi.waitFor(() => {
        expect(scrolled.map((e) => e.querySelector(".summary")?.textContent)).toEqual([
          "The one sought",
        ]);
      });
      expect(within(panel).getByText("Newer 0").closest("li")?.getAttribute("aria-current")).toBe(
        null,
      );
    });

    it("marks the Interaction a link names on the Company's page", async () => {
      renderAt(`/companies/${COMPANY.id}?interaction=${MISSING}`);
      const panel = await screen.findByRole("tabpanel", { name: "Interactions" });
      const older = await within(panel).findByText("Older");
      expect(older.closest("li")?.getAttribute("aria-current")).toBe("true");
    });
  });

  it("says when nothing matches", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/search": () => Response.json({ shortcuts: [], groups: [] }),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "xyz");
    expect(await screen.findByText("Nothing matches “xyz”.")).toBeDefined();
  });

  it("opens the results page on a kind with See all", async () => {
    const router = renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ini");
    await user.click(await screen.findByRole("link", { name: "See all 7 Companies" }));

    expect(await screen.findByRole("heading", { name: "Search results for “ini”" })).toBeDefined();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(router.state.location.search).toEqual({ q: "ini", type: "company" });
  });

  it("opens the results page on the first kind with results with Enter and nothing selected", async () => {
    const router = renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ini");
    await screen.findByRole("group", { name: "Companies" });
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { name: "Search results for “ini”" })).toBeDefined();
    expect(router.state.location.search).toEqual({ q: "ini", type: "company" });
  });

  it("opens the results page with Enter before the dropdown has answered", async () => {
    const router = renderAt("/");
    const user = userEvent.setup();
    await user.type(await searchBox(), "ini{Enter}");

    expect(await screen.findByRole("heading", { name: "Search results for “ini”" })).toBeDefined();
    // The page picks the first kind with results itself, and puts it in the URL.
    await vi.waitFor(() => {
      expect(router.state.location.search).toEqual({ q: "ini", type: "company" });
    });
  });

  describe("Products and Supplies", () => {
    const LICENCE: Product = {
      id: "77777777-7777-4777-8777-777777777771",
      name: "Licence",
      price: 49_900,
      retired: false,
      version: 1,
    };
    const OLD_LICENCE: Product = {
      id: "77777777-7777-4777-8777-777777777772",
      name: "Licence Classic",
      price: 1_000,
      retired: true,
      version: 3,
    };
    const PAPER = {
      id: "99999999-9999-4999-8999-999999999992",
      name: "Printer paper",
      otherNames: ["Licence paper"],
      unit: "box",
      version: 4,
    };
    const CATALOGUE: SearchDropdown = {
      shortcuts: [],
      groups: [
        {
          kind: "product",
          total: 2,
          results: [
            { kind: "product", id: LICENCE.id, title: "Licence", company: null, state: null },
            {
              kind: "product",
              id: OLD_LICENCE.id,
              title: "Licence Classic",
              company: null,
              state: "retired",
            },
          ],
        },
        {
          kind: "supply",
          total: 1,
          results: [
            { kind: "supply", id: PAPER.id, title: "Printer paper", company: null, state: null },
          ],
        },
      ],
    };

    function mockCatalogue(role: "admin" | "member"): void {
      mockApi({
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role })),
        "GET /api/companies": () => Response.json({ items: [], total: 0 }),
        "GET /api/search": (url) => {
          const type = url.searchParams.get("type");
          if (type === null) return Response.json(CATALOGUE);
          const group = CATALOGUE.groups.find((g) => g.kind === type);
          const page: SearchPage = {
            items: group?.results ?? [],
            total: group?.total ?? 0,
            kinds: SEARCH_KINDS.map((kind) => ({
              kind,
              total: CATALOGUE.groups.find((g) => g.kind === kind)?.total ?? 0,
            })),
          };
          return Response.json(page);
        },
        "GET /api/products": (url) =>
          Response.json({
            currency: "EUR",
            items:
              url.searchParams.get("includeRetired") === "true"
                ? [LICENCE, OLD_LICENCE]
                : [LICENCE],
          }),
        "GET /api/stages": () => Response.json({ items: [] }),
        "GET /api/settings/one-time-period": () => Response.json({ months: 12 }),
        "GET /api/supplies": () => Response.json({ items: [], total: 0 }),
        [`GET /api/supplies/${PAPER.id}/lines`]: () =>
          Response.json({ supply: PAPER, currency: "EUR", items: [], total: 0 }),
        [`GET /api/supplies/${PAPER.id}/history`]: () => Response.json({ items: [], total: 0 }),
      });
    }

    async function typed(q: string): Promise<void> {
      const user = userEvent.setup();
      await user.type(await searchBox(), q);
    }

    it("shows them in their groups, a retired Product marked Retired", async () => {
      mockCatalogue("member");
      renderAt("/");
      await typed("lic");
      const products = await screen.findByRole("group", { name: "Products" });
      expect(
        within(products)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["Licence", "Licence Classic Retired"]);
      expect(within(products).getByText("Retired")).toBeDefined();
      const supplies = screen.getByRole("group", { name: "Supplies" });
      expect(within(supplies).getByRole("option").textContent).toBe("Printer paper");
      expect(within(supplies).getByText("See all 1")).toBeDefined();
    });

    it("opens a Supply's page", async () => {
      mockCatalogue("member");
      renderAt("/");
      await typed("lic");
      await userEvent.setup().click(await screen.findByRole("option", { name: "Printer paper" }));
      expect(await screen.findByRole("heading", { name: "Printer paper" })).toBeDefined();
    });

    it("opens the Catalogue in Admin settings for an Admin's Product, showing it", async () => {
      mockCatalogue("admin");
      const router = renderAt("/");
      await typed("lic");
      await userEvent
        .setup()
        .click(await screen.findByRole("option", { name: /^Licence Classic/ }));
      expect(await screen.findByRole("heading", { name: "Admin settings" })).toBeDefined();
      expect(router.state.location.search).toEqual({ product: OLD_LICENCE.id });
      // Retired Products are hidden by default, so the Catalogue shows them to show this one.
      const products = screen.getByRole("region", { name: "Products" });
      expect(
        within(products).getByRole<HTMLInputElement>("checkbox", { name: "Show retired" }).checked,
      ).toBe(true);
      const row = (await within(products).findByText("Licence Classic")).closest("tr");
      expect(row?.getAttribute("aria-current")).toBe("true");
      expect(scrolled).toEqual([row]);
      const licence = within(products).getByText("Licence").closest("tr");
      expect(licence?.getAttribute("aria-current")).toBeNull();
    });

    it("shows a Member the Product read-only: its name, price and whether it is retired", async () => {
      mockCatalogue("member");
      renderAt("/");
      await typed("lic");
      await userEvent
        .setup()
        .click(await screen.findByRole("option", { name: /^Licence Classic/ }));
      expect(await screen.findByRole("heading", { name: "Licence Classic" })).toBeDefined();
      expect(screen.getByText("€10.00")).toBeDefined();
      expect(screen.getByText("Retired")).toBeDefined();
      expect(screen.queryByRole("button", { name: /edit|retire/i })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Admin settings" })).toBeNull();

      cleanup();
      renderAt(`/products/${LICENCE.id}`);
      expect(await screen.findByRole("heading", { name: "Licence" })).toBeDefined();
      expect(screen.getByText("€499.00")).toBeDefined();
      expect(screen.getByText("Active")).toBeDefined();
    });

    it.each([
      ["a Member", "member", `/products/${LICENCE.id}`],
      ["an Admin", "admin", `/admin?product=${LICENCE.id}`],
    ] as const)(
      "opens them from the results page as from the dropdown, for %s",
      async (_who, role, productHref) => {
        mockCatalogue(role);
        renderAt("/search?q=lic&type=product");
        const products = await screen.findByRole("tabpanel", { name: "Products 2" });
        const licence = await within(products).findByRole("link", { name: "Licence" });
        expect(licence.getAttribute("href")).toBe(productHref);
        expect(
          within(products)
            .getAllByRole("link")
            .map((link) => link.textContent),
        ).toEqual(["Licence", "Licence ClassicRetired"]);

        await userEvent.setup().click(screen.getByRole("tab", { name: "Supplies 1" }));
        const supplies = await screen.findByRole("tabpanel", { name: "Supplies 1" });
        const paper = await within(supplies).findByRole("link", { name: "Printer paper" });
        expect(paper.getAttribute("href")).toBe(`/supplies/${PAPER.id}`);
      },
    );

    it("tells a Member when the Product doesn't exist", async () => {
      mockCatalogue("member");
      renderAt("/products/77777777-7777-4777-8777-777777777779");
      expect((await screen.findByRole("alert")).textContent).toBe("This Product doesn't exist.");
    });
  });

  describe("Deals and Contracts", () => {
    const RENEWAL = "88888888-8888-4888-8888-888888888881";
    const FAIR = "88888888-8888-4888-8888-888888888883";
    const DEALS: SearchDropdown = {
      shortcuts: [],
      groups: [
        {
          kind: "deal",
          total: 2,
          results: [
            {
              kind: "deal",
              id: RENEWAL,
              title: "Licence renewal",
              company: { id: COMPANY.id, name: "Acme GmbH" },
              state: null,
            },
            {
              kind: "deal",
              id: "88888888-8888-4888-8888-888888888882",
              title: "Licences",
              company: { id: COMPANY.id, name: "Acme GmbH" },
              state: "lost",
            },
          ],
        },
        {
          kind: "contract",
          total: 3,
          results: [
            {
              kind: "contract",
              id: FAIR,
              title: "Partnership Contract",
              company: { id: COMPANY.id, name: "Acme GmbH" },
              state: "ended",
              contractKind: "partnership",
              term: null,
              startDate: "2026-02-01",
              endDate: "2026-06-30",
            },
            {
              kind: "contract",
              id: "88888888-8888-4888-8888-888888888884",
              title: "Partnership Contract",
              company: { id: COMPANY.id, name: "Acme GmbH" },
              state: "ended",
              contractKind: "partnership",
              term: null,
              startDate: "2026-03-01",
              endDate: "2026-12-09",
            },
            {
              kind: "contract",
              id: "88888888-8888-4888-8888-888888888885",
              title: "Partnership Contract",
              company: { id: COMPANY.id, name: "Acme GmbH" },
              state: "ended",
              contractKind: "partnership",
              term: null,
              startDate: "2026-04-01",
              endDate: "2027-01-31",
            },
          ],
        },
      ],
    };

    beforeEach(() => {
      // The viewer's today is 9 Dec 2026.
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-09T10:00:00"));
      mockApi({
        "GET /api/companies": () => Response.json({ items: [], total: 0 }),
        "GET /api/search": (url) => {
          const type = url.searchParams.get("type");
          if (type === null) return Response.json(DEALS);
          const group = DEALS.groups.find((g) => g.kind === type);
          const page: SearchPage = {
            items: group?.results ?? [],
            total: group?.total ?? 0,
            kinds: SEARCH_KINDS.map((kind) => ({
              kind,
              total: DEALS.groups.find((g) => g.kind === kind)?.total ?? 0,
            })),
          };
          return Response.json(page);
        },
        [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
        "GET /api/users": () => Response.json({ items: [] }),
        [`GET /api/companies/${COMPANY.id}/contact-persons`]: () =>
          Response.json({ items: [], total: 0 }),
      });
    });

    async function typed(q: string): Promise<void> {
      await userEvent.setup().type(await searchBox(), q);
    }

    it("shows Deals with their Company, a lost one marked Lost", async () => {
      renderAt("/");
      await typed("lic");
      const deals = await screen.findByRole("group", { name: "Deals" });
      expect(
        within(deals)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["Licence renewal Acme GmbH", "Licences Acme GmbH Lost"]);
    });

    it("opens a Deal on its Company's page with the Deal open", async () => {
      const router = renderAt("/");
      await typed("lic");
      await userEvent
        .setup()
        .click(await screen.findByRole("option", { name: /^Licence renewal/ }));
      expect(await screen.findByRole("heading", { name: "Acme GmbH" })).toBeDefined();
      expect(router.state.location.pathname).toBe(`/companies/${COMPANY.id}`);
      expect(router.state.location.search).toEqual({ deal: RENEWAL });
    });

    it("shows a Contract by its kind and start date, with its Company and when it ends or ended", async () => {
      renderAt("/");
      await typed("fair");
      const contracts = await screen.findByRole("group", { name: "Contracts" });
      expect(
        within(contracts)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([
        "Partnership Contract from 1 Feb 2026 Acme GmbH Ended 30 Jun 2026",
        "Partnership Contract from 1 Mar 2026 Acme GmbH Ended 9 Dec 2026",
        "Partnership Contract from 1 Apr 2026 Acme GmbH Ends 31 Jan 2027",
      ]);
    });

    it("opens a Contract on its Company's page with the Contract open", async () => {
      const router = renderAt("/");
      await typed("fair");
      await userEvent
        .setup()
        .click(await screen.findByRole("option", { name: /^Partnership Contract from 1 Feb/ }));
      expect(await screen.findByRole("heading", { name: "Acme GmbH" })).toBeDefined();
      expect(router.state.location.pathname).toBe(`/companies/${COMPANY.id}`);
      expect(router.state.location.search).toEqual({ contract: FAIR });
    });

    it("links Deals and Contracts on the results page to their Company's page", async () => {
      renderAt("/search?q=fair&type=contract");
      const contracts = await screen.findAllByRole("link", { name: /^Partnership Contract/ });
      expect(contracts.map((link) => link.textContent)).toEqual([
        "Partnership Contract from 1 Feb 2026Acme GmbHEnded 30 Jun 2026",
        "Partnership Contract from 1 Mar 2026Acme GmbHEnded 9 Dec 2026",
        "Partnership Contract from 1 Apr 2026Acme GmbHEnds 31 Jan 2027",
      ]);
      const [contract] = contracts;
      if (contract === undefined) throw new Error("No Contract listed");
      expect(contract.getAttribute("href")).toBe(`/companies/${COMPANY.id}?contract=${FAIR}`);
      await userEvent.setup().click(screen.getByRole("tab", { name: /^Deals/ }));
      const deal = await screen.findByRole("link", { name: /^Licence renewal/ });
      expect(deal.getAttribute("href")).toBe(`/companies/${COMPANY.id}?deal=${RENEWAL}`);
    });
  });

  describe("shortcuts", () => {
    const STAGES = [
      { id: "88888888-8888-4888-8888-888888888881", name: "Qualified", position: 1 },
      { id: "88888888-8888-4888-8888-888888888882", name: "Proposal", position: 2 },
      { id: "88888888-8888-4888-8888-888888888883", name: "Negotiation", position: 3 },
    ];
    const [, PROPOSAL, NEGOTIATION] = STAGES;
    const WITH_SHORTCUTS: SearchDropdown = {
      ...DROPDOWN,
      shortcuts: [
        { kind: "stage", id: PROPOSAL?.id ?? "", name: "Proposal", count: 12 },
        { kind: "stage", id: NEGOTIATION?.id ?? "", name: "Negotiation", count: 1 },
        { kind: "relationship", relationship: "prospect", name: "Prospect", count: 40 },
        { kind: "relationship", relationship: "partner", name: "Partner", count: 1 },
      ],
    };

    beforeEach(() => {
      mockApi({
        "GET /api/companies": (url) =>
          Response.json(
            url.searchParams.get("relationship") === "prospect"
              ? { items: [{ ...COMPANY, name: "Globex", relationships: ["prospect"] }], total: 1 }
              : { items: [COMPANY], total: 1 },
          ),
        "GET /api/search": () => Response.json(WITH_SHORTCUTS),
        "GET /api/deals": (url) => {
          const stageId = url.searchParams.get("stageId");
          const pipeline: DealPipeline = {
            currency: "EUR",
            stages: STAGES.map((stage) => ({
              stage,
              count: stageId === null || stageId === stage.id ? 12 : 0,
              total: 0,
            })),
            items: [],
            total: 0,
          };
          return Response.json(pipeline);
        },
      });
    });

    it("offers Stages and Relationships above every group, with their counts", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "pro");

      const groups = within(await screen.findByRole("listbox")).getAllByRole("group");
      expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
        "Shortcuts",
        "Companies",
      ]);
      expect(
        within(groups[0] ?? document.body)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([
        "Stage: Proposal · 12 open Deals",
        "Stage: Negotiation · 1 open Deal",
        "Relationship: Prospect · 40 Companies",
        "Relationship: Partner · 1 Company",
      ]);

      // The arrow keys start at the first shortcut.
      await user.keyboard("{ArrowDown}");
      expect(
        screen
          .getByRole("option", { name: "Stage: Proposal · 12 open Deals" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    it("says nothing matches only when there are neither shortcuts nor results", async () => {
      mockApi({
        "GET /api/companies": () => Response.json({ items: [], total: 0 }),
        "GET /api/search": () => Response.json({ ...WITH_SHORTCUTS, groups: [] }),
      });
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "pro");
      expect(await screen.findByRole("group", { name: "Shortcuts" })).toBeDefined();
      expect(screen.queryByText("Nothing matches “pro”.")).toBeNull();
    });

    it("opens the pipeline filtered to a Stage", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await user.type(await searchBox(), "pro");
      await screen.findByRole("group", { name: "Shortcuts" });
      await user.keyboard("{ArrowDown}{Enter}");

      expect(await screen.findByRole("heading", { name: "Proposal" })).toBeDefined();
      expect(screen.queryByRole("heading", { name: "Qualified" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Won and lost" })).toBeNull();
      const deals = calls.filter((c) => c.path === "/api/deals");
      expect(deals.length).toBeGreaterThan(0);
      for (const call of deals) {
        expect(new URLSearchParams(call.search).get("stageId")).toBe(PROPOSAL?.id);
      }

      await user.click(screen.getByRole("link", { name: "Show every Stage" }));
      expect(await screen.findByRole("heading", { name: "Qualified" })).toBeDefined();
      expect(await screen.findByRole("heading", { name: "Won and lost" })).toBeDefined();
    });

    it("opens the Companies list filtered to a Relationship, from the list itself too", async () => {
      renderAt("/");
      const user = userEvent.setup();
      await screen.findByRole("link", { name: COMPANY.name });
      await user.type(await searchBox(), "pro");
      await user.click(
        await screen.findByRole("option", { name: "Relationship: Prospect · 40 Companies" }),
      );

      expect(await screen.findByRole("link", { name: "Globex" })).toBeDefined();
      const filter = screen.getByRole("group", { name: "Relationship" });
      expect(
        within(filter).getByRole<HTMLInputElement>("checkbox", { name: "Prospect" }).checked,
      ).toBe(true);
      expect(
        new URLSearchParams(calls.filter((c) => c.path === "/api/companies").at(-1)?.search).getAll(
          "relationship",
        ),
      ).toEqual(["prospect"]);

      // Unticking it lists every Company again.
      await user.click(within(filter).getByRole("checkbox", { name: "Prospect" }));
      expect(await screen.findByRole("link", { name: COMPANY.name })).toBeDefined();
    });
  });
});

describe("search results page", () => {
  const result = (i: number): SearchResult => ({
    kind: "company",
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: `Initech ${String(i)}`,
    company: null,
    state: i === 2 ? "archived" : null,
  });
  const ALL = [1, 2, 3].map(result);
  const USERS: SearchResult[] = [
    {
      kind: "user",
      id: "77777777-7777-4777-8777-777777777777",
      title: "Ben Bauer",
      company: null,
      state: "deactivated",
    },
  ];

  beforeEach(() => {
    mockApi({
      "GET /api/search": (url) => {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const matches = url.searchParams.get("type") === "user" ? USERS : ALL;
        // Pages of two, as if the page size were two.
        const page: SearchPage = {
          items: matches.slice(offset, offset + 2),
          total: matches.length,
          kinds: [
            { kind: "company", total: ALL.length },
            { kind: "user", total: USERS.length },
          ],
        };
        return Response.json(page);
      },
      [`GET /api/companies/${result(1).id}`]: () =>
        Response.json({ ...COMPANY, id: result(1).id, name: "Initech 1" }),
      "GET /api/users": () => Response.json({ items: [] }),
      [`GET /api/companies/${result(1).id}/contact-persons`]: () =>
        Response.json({ items: [], total: 0 }),
    });
  });

  const pageCalls = () =>
    calls
      .filter((c) => c.path === "/api/search")
      .map((c) => Object.fromEntries(new URLSearchParams(c.search)));

  it("restores the query and kind from the URL, with each kind's count as a tab", async () => {
    renderAt("/search?q=ini&type=company");
    expect(await screen.findByRole("heading", { name: "Search results for “ini”" })).toBeDefined();
    const tab = await screen.findByRole("tab", { name: "Companies 3" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    const panel = screen.getByRole("tabpanel", { name: "Companies 3" });
    expect(
      within(panel)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Initech 1", "Initech 2Archived"]);
    expect(pageCalls()).toEqual([{ q: "ini", type: "company", limit: "50", offset: "0" }]);
  });

  it("loads more on request", async () => {
    renderAt("/search?q=ini&type=company");
    const user = userEvent.setup();
    const panel = await screen.findByRole("tabpanel", { name: "Companies 3" });
    expect(await within(panel).findAllByRole("link")).toHaveLength(2);

    await user.click(within(panel).getByRole("button", { name: "Show more" }));
    await vi.waitFor(() => {
      expect(within(panel).getAllByRole("link")).toHaveLength(3);
    });
    expect(pageCalls().map((c) => c["offset"])).toEqual(["0", "2"]);
    expect(within(panel).queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("switches kind through its tabs, keeping the query", async () => {
    const router = renderAt("/search?q=ini&type=company");
    const user = userEvent.setup();
    const companies = await screen.findByRole("tab", { name: "Companies 3" });
    await within(screen.getByRole("tabpanel", { name: "Companies 3" })).findAllByRole("link");

    await user.click(screen.getByRole("tab", { name: "Users 1" }));
    const users = await screen.findByRole("tabpanel", { name: "Users 1" });
    const ben = await within(users).findByRole("link", { name: /^Ben Bauer/ });
    expect(screen.getByRole("tab", { name: "Users 1" }).getAttribute("aria-selected")).toBe("true");
    expect(companies.getAttribute("aria-selected")).toBe("false");
    expect(within(users).getAllByRole("link")).toEqual([ben]);
    expect(ben.textContent).toBe("Ben BauerDeactivated");
    // A User opens their Interactions, from the page as from the dropdown.
    expect(ben.getAttribute("href")).toBe(
      "/interactions?user=77777777-7777-4777-8777-777777777777",
    );
    expect(router.state.location.search).toEqual({ q: "ini", type: "user" });
    expect(pageCalls()).toContainEqual({ q: "ini", type: "user", limit: "50", offset: "0" });

    await user.click(companies);
    const panel = await screen.findByRole("tabpanel", { name: "Companies 3" });
    await vi.waitFor(() => {
      expect(
        within(panel)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(["Initech 1", "Initech 2Archived"]);
    });
    expect(router.state.location.search).toEqual({ q: "ini", type: "company" });
  });

  it("opens a result", async () => {
    renderAt("/search?q=ini&type=company");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("link", { name: "Initech 1" }));
    expect(await screen.findByRole("heading", { name: "Initech 1" })).toBeDefined();
  });

  it("says when nothing matches", async () => {
    mockApi({
      "GET /api/search": () =>
        Response.json({ items: [], total: 0, kinds: [{ kind: "company", total: 0 }] }),
    });
    renderAt("/search?q=xyz&type=company");
    expect(await screen.findByText("No Companies match “xyz”.")).toBeDefined();
  });

  it("asks for a longer query than 2 characters, without searching", async () => {
    renderAt("/search?q=i");
    expect(await screen.findByText("Type at least 2 characters to search.")).toBeDefined();
    expect(pageCalls()).toEqual([]);
  });

  describe("include archived", () => {
    it("is ticked into the URL and the search, and kept across tabs", async () => {
      const router = renderAt("/search?q=ini&type=company");
      const user = userEvent.setup();
      const toggle = await screen.findByRole("checkbox", { name: "Include archived" });
      expect((toggle as HTMLInputElement).checked).toBe(false);

      await user.click(toggle);
      await vi.waitFor(() => {
        expect(router.state.location.search).toEqual({
          q: "ini",
          type: "company",
          includeArchived: true,
        });
      });
      expect(pageCalls()).toContainEqual({
        q: "ini",
        type: "company",
        limit: "50",
        offset: "0",
        includeArchived: "true",
      });

      await user.click(screen.getByRole("tab", { name: "Users 1" }));
      await vi.waitFor(() => {
        expect(router.state.location.search).toEqual({
          q: "ini",
          type: "user",
          includeArchived: true,
        });
      });

      await user.click(screen.getByRole("checkbox", { name: "Include archived" }));
      await vi.waitFor(() => {
        expect(router.state.location.search).toEqual({ q: "ini", type: "user" });
      });
    });

    it("is restored from the URL", async () => {
      renderAt("/search?q=ini&type=company&includeArchived=true");
      const toggle = await screen.findByRole("checkbox", { name: "Include archived" });
      expect((toggle as HTMLInputElement).checked).toBe(true);
      await screen.findByRole("tab", { name: "Companies 3" });
      expect(pageCalls()).toEqual([
        { q: "ini", type: "company", limit: "50", offset: "0", includeArchived: "true" },
      ]);
    });

    it("is not offered to a Member who Owns no Company", async () => {
      mockApi({
        "GET /api/auth/me": () => Response.json(session({ ...ADA, role: "member" })),
        "GET /api/search": () =>
          Response.json({ items: [], total: 0, kinds: [{ kind: "company", total: 0 }] }),
      });
      renderAt("/search?q=ini&type=company");
      await screen.findByText("No Companies match “ini”.");
      expect(screen.queryByRole("checkbox", { name: "Include archived" })).toBeNull();
    });

    it("is offered to a Member who Owns a Company", async () => {
      mockApi({
        "GET /api/auth/me": () =>
          Response.json(session({ ...ADA, role: "member" }, 3600, [COMPANY.id])),
        "GET /api/search": () =>
          Response.json({ items: [], total: 0, kinds: [{ kind: "company", total: 0 }] }),
      });
      renderAt("/search?q=ini&type=company");
      expect(await screen.findByRole("checkbox", { name: "Include archived" })).toBeDefined();
    });

    it("opens an archived result in the Archived view, on its kind's tab, found by its title", async () => {
      mockApi({
        "GET /api/search": () =>
          Response.json({
            items: [result(2)],
            total: 1,
            kinds: [{ kind: "company", total: 1 }],
          }),
        "GET /api/archived/companies": () => Response.json({ items: [], total: 0 }),
      });
      renderAt("/search?q=ini&type=company&includeArchived=true");
      const user = userEvent.setup();
      const link = await screen.findByRole("link", { name: /^Initech 2/ });
      const href = new URL(link.getAttribute("href") ?? "", "http://localhost");
      expect(href.pathname).toBe("/archived");
      expect(Object.fromEntries(href.searchParams)).toEqual({
        kind: "company",
        search: "Initech 2",
      });

      await user.click(link);
      expect(await screen.findByRole("heading", { name: "Archived" })).toBeDefined();
      expect(screen.getByRole("tab", { name: "Companies" }).getAttribute("aria-selected")).toBe(
        "true",
      );
      const box = screen.getByRole("searchbox", { name: "Search archived companies" });
      expect((box as HTMLInputElement).value).toBe("Initech 2");
      await vi.waitFor(() => {
        expect(
          calls.some(
            (c) =>
              c.path === "/api/archived/companies" &&
              new URLSearchParams(c.search).get("search") === "Initech 2",
          ),
        ).toBe(true);
      });
    });

    it("never reaches the dropdown", async () => {
      renderAt("/search?q=ini&type=company&includeArchived=true");
      const user = userEvent.setup();
      await screen.findByRole("tab", { name: "Companies 3" });
      await user.type(screen.getByRole("combobox", { name: "Search" }), "glo");
      await vi.waitFor(() => {
        expect(pageCalls()).toContainEqual({ q: "glo" });
      });
      expect(pageCalls().filter((c) => c["type"] === undefined)).toEqual([{ q: "glo" }]);
    });
  });
});

describe("header search for Contact persons", () => {
  const person = (id: string, title: string, company: string): SearchResult => ({
    kind: "contact-person",
    id,
    title,
    company: { id: COMPANY.id, name: company },
    state: null,
  });
  const DROPDOWN: SearchDropdown = {
    shortcuts: [],
    groups: [
      {
        kind: "company",
        total: 1,
        results: [
          { kind: "company", id: COMPANY.id, title: "Lovelace Labs", company: null, state: null },
        ],
      },
      {
        kind: "contact-person",
        total: 4,
        results: [
          person(CONTACT_PERSON.id, "Ada Lovelace", "Acme GmbH"),
          person("44444444-4444-4444-8444-444444444444", "Ada Byron", "Initech"),
        ],
      },
    ],
  };

  beforeEach(() => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "GET /api/search": () => Response.json(DROPDOWN),
      [`GET /api/contact-persons/${CONTACT_PERSON.id}`]: () => Response.json(CONTACT_PERSON),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
    });
  });

  it("shows the Contact persons group after Companies, each with their Company", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await screen.findByRole("combobox", { name: "Search" }), "ada");
    const group = await screen.findByRole("group", { name: "Contact persons" });
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("group")
        .map((g) => g.getAttribute("aria-label")),
    ).toEqual(["Companies", "Contact persons"]);
    expect(
      within(group)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Ada Lovelace · Acme GmbH", "Ada Byron · Initech"]);
    expect(within(group).getByText("See all 4")).toBeDefined();
  });

  it("opens a Contact person's page", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await user.type(await screen.findByRole("combobox", { name: "Search" }), "ada");
    await user.click(await screen.findByRole("option", { name: /^Ada Lovelace/ }));
    expect(await screen.findByRole("heading", { name: "Ada Lovelace" })).toBeDefined();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("lists Contact persons on the results page, each opening their page", async () => {
    const page: SearchPage = {
      items: [person(CONTACT_PERSON.id, "Ada Lovelace", "Acme GmbH")],
      total: 1,
      kinds: [
        { kind: "company", total: 0 },
        { kind: "contact-person", total: 1 },
        { kind: "user", total: 0 },
      ],
    };
    mockApi({
      "GET /api/search": () => Response.json(page),
      [`GET /api/contact-persons/${CONTACT_PERSON.id}`]: () => Response.json(CONTACT_PERSON),
      [`GET /api/companies/${COMPANY.id}`]: () => Response.json(COMPANY),
    });
    renderAt("/search?q=ada&type=contact-person");
    const panel = await screen.findByRole("tabpanel", { name: "Contact persons 1" });
    const link = await within(panel).findByRole("link", { name: /^Ada Lovelace/ });
    expect(link.textContent).toBe("Ada LovelaceAcme GmbH");
    const user = userEvent.setup();
    await user.click(link);
    expect(await screen.findByRole("heading", { name: "Ada Lovelace" })).toBeDefined();
  });
});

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

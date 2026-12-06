import type { Company, Employee } from "@customcrm/shared";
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
  employeeCount: 1,
  createdAt: "2026-12-06T10:00:00.000Z",
  updatedAt: "2026-12-06T10:00:00.000Z",
  version: 1,
};

const EMPLOYEE: Employee = {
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

type Handler = (url: URL, init: RequestInit) => Response;

let calls: { method: string; path: string; body: unknown }[];

function mockApi(handlers: Record<string, Handler>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, "http://localhost");
      const method = init.method ?? "GET";
      calls.push({
        method,
        path: url.pathname,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      const handler = handlers[`${method} ${url.pathname}`];
      return Promise.resolve(
        handler === undefined
          ? Response.json({ type: "about:blank", title: "Not Found", status: 404 }, { status: 404 })
          : handler(url, init),
      );
    }),
  );
}

function renderAt(path: string): void {
  const router = createAppRouter();
  router.update({ history: createMemoryHistory({ initialEntries: [path] }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("companies page", () => {
  it("lists companies with their employee counts", async () => {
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

  it("shows the server's message when a name is taken", async () => {
    mockApi({
      "GET /api/companies": () => Response.json({ items: [], total: 0 }),
      "POST /api/companies": () =>
        Response.json(
          {
            type: "about:blank",
            title: "Conflict",
            status: 409,
            detail: "A company with this name already exists.",
          },
          { status: 409 },
        ),
    });
    renderAt("/");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "New company" }));
    await user.type(screen.getByLabelText("Name *"), "Acme GmbH");
    await user.click(screen.getByRole("button", { name: "Create company" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "A company with this name already exists.",
    );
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
      [`GET /api/companies/${COMPANY.id}/employees`]: () =>
        Response.json({ items: [EMPLOYEE], total: 1 }),
      [`PATCH /api/companies/${COMPANY.id}`]: () =>
        Response.json(
          {
            type: "about:blank",
            title: "Conflict",
            status: 409,
            detail: "Someone else changed this record since you loaded it. Reload and try again.",
          },
          { status: 409 },
        ),
    });
  });

  it("shows company details and its employees", async () => {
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
  });

  it("shows a friendly message for a malformed company id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderAt("/companies/not-a-uuid");
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be shown/);
    expect(calls).toEqual([]);
  });
});

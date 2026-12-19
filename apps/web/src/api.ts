import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  IDLE_EXPIRES_IN_HEADER,
  archivedCompanyPageSchema,
  archivedContactPersonPageSchema,
  archivedContractPageSchema,
  archivedDealPageSchema,
  archivedFollowUpPageSchema,
  archivedInteractionPageSchema,
  companyPageSchema,
  companySchema,
  contactPersonPageSchema,
  contactPersonSchema,
  followUpCountSchema,
  followUpPageSchema,
  followUpSchema,
  healthSchema,
  historyPageSchema,
  interactionPageSchema,
  interactionSchema,
  isProblem,
  problemSchema,
  readIdleExpiresIn,
  meSchema,
  oneTimePeriodSchema,
  productListSchema,
  productSchema,
  supplyLinePageSchema,
  supplyPageSchema,
  supplySchema,
  sessionStatusSchema,
  searchDropdownSchema,
  searchPageSchema,
  stageListSchema,
  stageSchema,
  userChoiceListSchema,
  type Archive,
  type ArchivedCompanyPage,
  type ArchivedContactPersonPage,
  type ArchivedContractPage,
  type ArchivedContractQuery,
  type ArchivedDealPage,
  type ArchivedDealQuery,
  type ArchivedFollowUpPage,
  type ArchivedFollowUpQuery,
  type ArchivedInteractionPage,
  type Company,
  type CompanyCreate,
  type CompanyPage,
  type CompanyRestore,
  type CompanyUpdate,
  type DevSignIn,
  type ContactPerson,
  type ContactPersonCreate,
  type ContactPersonPage,
  type ContactPersonRestore,
  type ContactPersonUpdate,
  type FollowUp,
  type FollowUpArchive,
  type FollowUpCount,
  type FollowUpCountQuery,
  type FollowUpCreate,
  type FollowUpPage,
  type FollowUpQuery,
  contractPageSchema,
  contractSchema,
  dealPageSchema,
  dealPipelineSchema,
  dealSchema,
  type Contract,
  type ContractArchive,
  type ContractCreate,
  type ContractEnd,
  type ContractPage,
  type ContractUpdate,
  type Deal,
  type DealCreate,
  type DealArchive,
  type DealLose,
  type DealPage,
  type DealPipeline,
  type DealPipelineQuery,
  type DealUpdate,
  type DealWin,
  type FollowUpUpdate,
  type Health,
  type HistoryPage,
  type HistoryQuery,
  type Interaction,
  type InteractionArchive,
  type InteractionCreate,
  type InteractionPage,
  type InteractionQuery,
  type InteractionUpdate,
  type CompanyListQuery,
  type ListQuery,
  type Problem,
  type ProblemName,
  type Me,
  type OneTimePeriod,
  type Product,
  type ProductCreate,
  type ProductList,
  type ProductListQuery,
  type ProductUpdate,
  type Supply,
  type SupplyCreate,
  type SupplyLinePage,
  type SupplyLineQuery,
  type SupplyListQuery,
  type SupplyMerge,
  type SupplyPage,
  type SupplyUpdate,
  type SearchDropdown,
  type SearchKind,
  type SearchPage,
  type SearchQuery,
  type SessionStatus,
  type Stage,
  type StageCreate,
  type StageList,
  type StageUpdate,
  type UnansweredQuery,
  type UserChoiceList,
  type UserChoiceQuery,
} from "@customcrm/shared";
import { z } from "zod";

/**
 * A failed API call. `problem` is the API's typed RFC 9457 problem; it is undefined only when
 * the answer didn't come from the API (such as a proxy's error page).
 */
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

/** Whether an error is the API answering with this kind of problem. */
export function isApiProblem(error: unknown, name: ProblemName): error is ApiError {
  return error instanceof ApiError && isProblem(error.problem, name);
}

/** What an answer of the API said about the Session. Answers that say nothing report nothing. */
export type SessionEvent =
  /** The Session is active, with this many seconds left until the idle limit. */
  | { kind: "time-left"; seconds: number }
  /** A request answered 401: the Session has ended (or never existed). */
  | { kind: "ended" };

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

  // The API alone decides what counts as activity; it reports the time left that results.
  const seconds = readIdleExpiresIn(res.headers.get(IDLE_EXPIRES_IN_HEADER));
  if (seconds !== undefined) emit({ kind: "time-left", seconds });
  if (!res.ok) {
    const parsed = problemSchema.safeParse(await res.json().catch(() => undefined));
    const problem = parsed.success ? parsed.data : undefined;
    if (isProblem(problem, "no-session")) emit({ kind: "ended" });
    throw new ApiError(res.status, problem);
  }
  // Every response is validated: the client never trusts shapes blindly.
  return schema.parse(res.status === 204 ? null : await res.json());
}

/**
 * The query string of these parameters; those left out, and an empty search, are not sent. A list
 * is sent as the parameter repeated, once per item.
 */
function query(
  params:
    | ListQuery
    | CompanyListQuery
    | HistoryQuery
    | UserChoiceQuery
    | UnansweredQuery
    | FollowUpQuery
    | FollowUpCountQuery
    | ProductListQuery
    | DealPipelineQuery
    | SearchQuery
    | SupplyLineQuery,
): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (
        typeof item === "string"
          ? item !== ""
          : typeof item === "number" || typeof item === "boolean"
      ) {
        search.append(name, String(item));
      }
    }
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

const noContent = z.null();

export const api = {
  health: (signal?: AbortSignal): Promise<Health> =>
    request(healthSchema, "/health/ready", { signal }),

  me: (signal?: AbortSignal): Promise<Me> => request(meSchema, "/auth/me", { signal }),
  search: (params: SearchQuery, signal?: AbortSignal): Promise<SearchDropdown> =>
    request(searchDropdownSchema, `/search${query(params)}`, { signal }),
  /** The results page: one kind's matches, a page at a time, and each kind's total. */
  searchPage: (
    params: SearchQuery & { type: SearchKind },
    signal?: AbortSignal,
  ): Promise<SearchPage> => request(searchPageSchema, `/search${query(params)}`, { signal }),
  devSignIn: (body: DevSignIn): Promise<SessionStatus> =>
    request(sessionStatusSchema, "/auth/dev-sign-in", { method: "POST", body }),
  signOut: (): Promise<null> => request(noContent, "/auth/sign-out", { method: "POST" }),

  listCompanies: (params: CompanyListQuery, signal?: AbortSignal): Promise<CompanyPage> =>
    request(companyPageSchema, `/companies${query(params)}`, { signal }),
  getCompany: (id: string, signal?: AbortSignal): Promise<Company> =>
    request(companySchema, `/companies/${encodeURIComponent(id)}`, { signal }),
  createCompany: (body: CompanyCreate): Promise<Company> =>
    request(companySchema, "/companies", { method: "POST", body }),
  updateCompany: (id: string, body: CompanyUpdate): Promise<Company> =>
    request(companySchema, `/companies/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  archiveCompany: (id: string, body: Archive): Promise<null> =>
    request(noContent, `/companies/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body,
    }),

  listContactPersons: (
    companyId: string,
    params: ListQuery,
    signal?: AbortSignal,
  ): Promise<ContactPersonPage> =>
    request(
      contactPersonPageSchema,
      `/companies/${encodeURIComponent(companyId)}/contact-persons${query(params)}`,
      { signal },
    ),
  createContactPerson: (companyId: string, body: ContactPersonCreate): Promise<ContactPerson> =>
    request(contactPersonSchema, `/companies/${encodeURIComponent(companyId)}/contact-persons`, {
      method: "POST",
      body,
    }),
  updateContactPerson: (id: string, body: ContactPersonUpdate): Promise<ContactPerson> =>
    request(contactPersonSchema, `/contact-persons/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body,
    }),
  archiveContactPerson: (id: string, body: Archive): Promise<null> =>
    request(noContent, `/contact-persons/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body,
    }),
  getContactPerson: (id: string, signal?: AbortSignal): Promise<ContactPerson> =>
    request(contactPersonSchema, `/contact-persons/${encodeURIComponent(id)}`, { signal }),

  companyHistory: (id: string, params: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage> =>
    request(historyPageSchema, `/companies/${encodeURIComponent(id)}/history${query(params)}`, {
      signal,
    }),
  contactPersonHistory: (
    id: string,
    params: HistoryQuery,
    signal?: AbortSignal,
  ): Promise<HistoryPage> =>
    request(
      historyPageSchema,
      `/contact-persons/${encodeURIComponent(id)}/history${query(params)}`,
      { signal },
    ),

  logInteraction: (companyId: string, body: InteractionCreate): Promise<Interaction> =>
    request(interactionSchema, `/companies/${encodeURIComponent(companyId)}/interactions`, {
      method: "POST",
      body,
    }),
  companyInteractions: (
    id: string,
    params: InteractionQuery,
    signal?: AbortSignal,
  ): Promise<InteractionPage> =>
    request(
      interactionPageSchema,
      `/companies/${encodeURIComponent(id)}/interactions${query(params)}`,
      { signal },
    ),
  contactPersonInteractions: (
    id: string,
    params: InteractionQuery,
    signal?: AbortSignal,
  ): Promise<InteractionPage> =>
    request(
      interactionPageSchema,
      `/contact-persons/${encodeURIComponent(id)}/interactions${query(params)}`,
      { signal },
    ),
  userInteractions: (
    userId: string,
    params: InteractionQuery,
    signal?: AbortSignal,
  ): Promise<InteractionPage> =>
    request(
      interactionPageSchema,
      `/users/${encodeURIComponent(userId)}/interactions${query(params)}`,
      { signal },
    ),
  /** The Unanswered Interactions, oldest first: everyone's, or those `userId` took part in. */
  unansweredInteractions: (
    params: UnansweredQuery,
    signal?: AbortSignal,
  ): Promise<InteractionPage> =>
    request(interactionPageSchema, `/interactions/unanswered${query(params)}`, { signal }),
  updateInteraction: (id: string, body: InteractionUpdate): Promise<Interaction> =>
    request(interactionSchema, `/interactions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body,
    }),
  interactionHistory: (
    id: string,
    params: HistoryQuery,
    signal?: AbortSignal,
  ): Promise<HistoryPage> =>
    request(historyPageSchema, `/interactions/${encodeURIComponent(id)}/history${query(params)}`, {
      signal,
    }),
  /**
   * Users by name: the active ones, who can take part in an Interaction, or with
   * `includeDeactivated` everyone.
   */
  listUsers: (params: UserChoiceQuery, signal?: AbortSignal): Promise<UserChoiceList> =>
    request(userChoiceListSchema, `/users${query(params)}`, { signal }),

  planFollowUp: (companyId: string, body: FollowUpCreate): Promise<FollowUp> =>
    request(followUpSchema, `/companies/${encodeURIComponent(companyId)}/follow-ups`, {
      method: "POST",
      body,
    }),
  /** Marks it Done (`done`) or undoes that, or edits it. */
  updateFollowUp: (id: string, body: FollowUpUpdate): Promise<FollowUp> =>
    request(followUpSchema, `/follow-ups/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  companyFollowUps: (
    id: string,
    params: FollowUpQuery,
    signal?: AbortSignal,
  ): Promise<FollowUpPage> =>
    request(followUpPageSchema, `/companies/${encodeURIComponent(id)}/follow-ups${query(params)}`, {
      signal,
    }),
  contactPersonFollowUps: (
    id: string,
    params: FollowUpQuery,
    signal?: AbortSignal,
  ): Promise<FollowUpPage> =>
    request(
      followUpPageSchema,
      `/contact-persons/${encodeURIComponent(id)}/follow-ups${query(params)}`,
      { signal },
    ),
  interactionFollowUps: (
    id: string,
    params: FollowUpQuery,
    signal?: AbortSignal,
  ): Promise<FollowUpPage> =>
    request(
      followUpPageSchema,
      `/interactions/${encodeURIComponent(id)}/follow-ups${query(params)}`,
      { signal },
    ),
  userFollowUps: (
    userId: string,
    params: FollowUpQuery,
    signal?: AbortSignal,
  ): Promise<FollowUpPage> =>
    request(followUpPageSchema, `/users/${encodeURIComponent(userId)}/follow-ups${query(params)}`, {
      signal,
    }),
  /** The signed-in User's not Done and due on or before `today`, the browser's local date. */
  followUpCount: (params: FollowUpCountQuery, signal?: AbortSignal): Promise<FollowUpCount> =>
    request(followUpCountSchema, `/follow-ups/count${query(params)}`, { signal }),
  followUpHistory: (id: string, params: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage> =>
    request(historyPageSchema, `/follow-ups/${encodeURIComponent(id)}/history${query(params)}`, {
      signal,
    }),

  listArchivedCompanies: (params: ListQuery, signal?: AbortSignal): Promise<ArchivedCompanyPage> =>
    request(archivedCompanyPageSchema, `/archived/companies${query(params)}`, { signal }),
  listArchivedContactPersons: (
    params: ListQuery,
    signal?: AbortSignal,
  ): Promise<ArchivedContactPersonPage> =>
    request(archivedContactPersonPageSchema, `/archived/contact-persons${query(params)}`, {
      signal,
    }),
  listArchivedInteractions: (
    params: InteractionQuery,
    signal?: AbortSignal,
  ): Promise<ArchivedInteractionPage> =>
    request(archivedInteractionPageSchema, `/archived/interactions${query(params)}`, { signal }),
  archiveInteraction: (id: string, body: InteractionArchive): Promise<null> =>
    request(noContent, `/interactions/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body,
    }),
  /** Refused (`company-archived`) while its Company is archived. */
  restoreInteraction: (id: string, body: InteractionArchive): Promise<Interaction> =>
    request(interactionSchema, `/interactions/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body,
    }),
  listArchivedFollowUps: (
    params: ArchivedFollowUpQuery,
    signal?: AbortSignal,
  ): Promise<ArchivedFollowUpPage> =>
    request(archivedFollowUpPageSchema, `/archived/follow-ups${query(params)}`, { signal }),
  archiveFollowUp: (id: string, body: FollowUpArchive): Promise<null> =>
    request(noContent, `/follow-ups/${encodeURIComponent(id)}/archive`, {
      method: "POST",
      body,
    }),
  /** Refused (`company-archived`) while its Company is archived. */
  restoreFollowUp: (id: string, body: FollowUpArchive): Promise<FollowUp> =>
    request(followUpSchema, `/follow-ups/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body,
    }),
  /** The currency and the Products by name: the active ones, or with `includeRetired` all. */
  listProducts: (params: ProductListQuery, signal?: AbortSignal): Promise<ProductList> =>
    request(productListSchema, `/products${query(params)}`, { signal }),
  addProduct: (body: ProductCreate): Promise<Product> =>
    request(productSchema, "/products", { method: "POST", body }),
  /** Renames, reprices or retires it. */
  updateProduct: (id: string, body: ProductUpdate): Promise<Product> =>
    request(productSchema, `/products/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  /** Supplies by primary name; `search` finds them by any of their names. */
  listSupplies: (params: SupplyListQuery, signal?: AbortSignal): Promise<SupplyPage> =>
    request(supplyPageSchema, `/supplies${query(params)}`, { signal }),
  /** Owners of any Company and Admins. */
  addSupply: (body: SupplyCreate): Promise<Supply> =>
    request(supplySchema, "/supplies", { method: "POST", body }),
  /** Adds other names to it (Owners of any Company and Admins). */
  /** Adds other names (Owners and Admins); renames, removes names, changes the unit (Admins). */
  updateSupply: (id: string, body: SupplyUpdate): Promise<Supply> =>
    request(supplySchema, `/supplies/${encodeURIComponent(id)}`, { method: "PATCH", body }),

  /** Merges another Supply (`supplyId`) into this one (Admins). */
  mergeSupply: (id: string, body: SupplyMerge): Promise<Supply> =>
    request(supplySchema, `/supplies/${encodeURIComponent(id)}/merge`, { method: "POST", body }),

  /** What the Team buys of a Supply, from each Supplier. */
  supplyLines: (
    id: string,
    params: SupplyLineQuery,
    signal?: AbortSignal,
  ): Promise<SupplyLinePage> =>
    request(supplyLinePageSchema, `/supplies/${encodeURIComponent(id)}/lines${query(params)}`, {
      signal,
    }),

  supplyHistory: (id: string, params: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage> =>
    request(historyPageSchema, `/supplies/${encodeURIComponent(id)}/history${query(params)}`, {
      signal,
    }),
  listStages: (signal?: AbortSignal): Promise<StageList> =>
    request(stageListSchema, "/stages", { signal }),
  /** Adds it at the end of the list. */
  addStage: (body: StageCreate): Promise<Stage> =>
    request(stageSchema, "/stages", { method: "POST", body }),
  /** Renames it, or moves it to a position. */
  updateStage: (id: string, body: StageUpdate): Promise<Stage> =>
    request(stageSchema, `/stages/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  /** Refused (`cannot-remove-stage`) for the last Stage and for one an open Deal stands in. */
  removeStage: (id: string): Promise<null> =>
    request(noContent, `/stages/${encodeURIComponent(id)}`, { method: "DELETE" }),
  oneTimePeriod: (signal?: AbortSignal): Promise<OneTimePeriod> =>
    request(oneTimePeriodSchema, "/settings/one-time-period", { signal }),
  setOneTimePeriod: (body: OneTimePeriod): Promise<OneTimePeriod> =>
    request(oneTimePeriodSchema, "/settings/one-time-period", { method: "PUT", body }),

  openDeal: (companyId: string, body: DealCreate): Promise<Deal> =>
    request(dealSchema, `/companies/${encodeURIComponent(companyId)}/deals`, {
      method: "POST",
      body,
    }),
  /** Edits it, or moves it to another Stage. */
  updateDeal: (id: string, body: DealUpdate): Promise<Deal> =>
    request(dealSchema, `/deals/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  companyDeals: (id: string, params: HistoryQuery, signal?: AbortSignal): Promise<DealPage> =>
    request(dealPageSchema, `/companies/${encodeURIComponent(id)}/deals${query(params)}`, {
      signal,
    }),
  /** The pipeline, or won and lost Deals (`state`), across Companies. */
  dealPipeline: (params: DealPipelineQuery, signal?: AbortSignal): Promise<DealPipeline> =>
    request(dealPipelineSchema, `/deals${query(params)}`, { signal }),
  /** Owners and Admins archive a Deal on its own; it stops counting for the Relationships. */
  archiveDeal: (id: string, body: DealArchive): Promise<null> =>
    request(noContent, `/deals/${encodeURIComponent(id)}/archive`, { method: "POST", body }),
  /** Refused (`company-archived`) while its Company is archived. */
  restoreDeal: (id: string, body: DealArchive): Promise<Deal> =>
    request(dealSchema, `/deals/${encodeURIComponent(id)}/restore`, { method: "POST", body }),
  listArchivedDeals: (params: ArchivedDealQuery, signal?: AbortSignal): Promise<ArchivedDealPage> =>
    request(archivedDealPageSchema, `/archived/deals${query(params)}`, { signal }),
  /**
   * Wins a Deal into a sales Contract. Refused (`cannot-decide-deal`) for anyone but the Company's
   * Owners and Admins.
   */
  winDeal: (id: string, body: DealWin): Promise<Deal> =>
    request(dealSchema, `/deals/${encodeURIComponent(id)}/win`, { method: "POST", body }),
  /** Refused (`cannot-decide-deal`) for anyone but the Company's Owners and Admins. */
  loseDeal: (id: string, body: DealLose): Promise<Deal> =>
    request(dealSchema, `/deals/${encodeURIComponent(id)}/lose`, { method: "POST", body }),
  dealHistory: (id: string, params: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage> =>
    request(historyPageSchema, `/deals/${encodeURIComponent(id)}/history${query(params)}`, {
      signal,
    }),

  /** Enters a Contract by hand (Owners and Admins). */
  enterContract: (companyId: string, body: ContractCreate): Promise<Contract> =>
    request(contractSchema, `/companies/${encodeURIComponent(companyId)}/contracts`, {
      method: "POST",
      body,
    }),
  /** Edits its start date, and its lines and Discount or its texts (Owners and Admins). */
  updateContract: (id: string, body: ContractUpdate): Promise<Contract> =>
    request(contractSchema, `/contracts/${encodeURIComponent(id)}`, { method: "PATCH", body }),
  /** Ends a partnership Contract by hand (Owners and Admins). */
  endContract: (id: string, body: ContractEnd): Promise<Contract> =>
    request(contractSchema, `/contracts/${encodeURIComponent(id)}/end`, { method: "POST", body }),
  companyContracts: (
    id: string,
    params: HistoryQuery,
    signal?: AbortSignal,
  ): Promise<ContractPage> =>
    request(contractPageSchema, `/companies/${encodeURIComponent(id)}/contracts${query(params)}`, {
      signal,
    }),
  /** Owners and Admins archive a Contract on its own; it stops counting for the Relationships. */
  archiveContract: (id: string, body: ContractArchive): Promise<null> =>
    request(noContent, `/contracts/${encodeURIComponent(id)}/archive`, { method: "POST", body }),
  /** Refused (`company-archived`) while its Company is archived. */
  restoreContract: (id: string, body: ContractArchive): Promise<Contract> =>
    request(contractSchema, `/contracts/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body,
    }),
  listArchivedContracts: (
    params: ArchivedContractQuery,
    signal?: AbortSignal,
  ): Promise<ArchivedContractPage> =>
    request(archivedContractPageSchema, `/archived/contracts${query(params)}`, { signal }),
  contractHistory: (id: string, params: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage> =>
    request(historyPageSchema, `/contracts/${encodeURIComponent(id)}/history${query(params)}`, {
      signal,
    }),

  restoreCompany: (id: string, body: CompanyRestore): Promise<Company> =>
    request(companySchema, `/companies/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body,
    }),
  restoreContactPerson: (id: string, body: ContactPersonRestore): Promise<ContactPerson> =>
    request(contactPersonSchema, `/contact-persons/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body,
    }),
};

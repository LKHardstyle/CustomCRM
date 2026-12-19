import {
  idSchema,
  relationshipFilterSchema,
  searchKindSchema,
  type RelationshipFilterValue,
  type SearchKind,
} from "@customcrm/shared";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
  Outlet,
  useNavigate,
} from "@tanstack/react-router";
import { SignedInLayout } from "./components/SignedInLayout.tsx";
import { AdminSettingsPage } from "./pages/AdminSettingsPage.tsx";
import { ArchivedPage } from "./pages/ArchivedPage.tsx";
import { CompaniesPage } from "./pages/CompaniesPage.tsx";
import { CompanyPage } from "./pages/CompanyPage.tsx";
import { ContactPersonPage } from "./pages/ContactPersonPage.tsx";
import { DevSignInPage } from "./pages/DevSignInPage.tsx";
import { FollowUpsPage } from "./pages/FollowUpsPage.tsx";
import { InteractionsPage } from "./pages/InteractionsPage.tsx";
import { NoAccessPage } from "./pages/NoAccessPage.tsx";
import { PipelinePage } from "./pages/PipelinePage.tsx";
import { ProductPage } from "./pages/ProductPage.tsx";
import { SearchPage } from "./pages/SearchPage.tsx";
import { SignedOutPage } from "./pages/SignedOutPage.tsx";
import { SignInFailedPage } from "./pages/SignInFailedPage.tsx";
import { SupplyPage } from "./pages/SupplyPage.tsx";

export interface RouterContext {
  /** Leaves the app for a URL outside it (a full page load), such as the start of sign-in. */
  leave: (url: string) => void;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  // Never render raw error details (they may contain internals); log them for developers instead.
  errorComponent: ({ error }) => {
    console.error(error); // eslint-disable-line no-console -- surfaced for debugging only
    return (
      <main>
        <p role="alert">
          This page could not be shown. <Link to="/">Go to companies</Link>
        </p>
      </main>
    );
  },
  notFoundComponent: () => (
    <main>
      <p>
        Page not found. <Link to="/">Go to companies</Link>
      </p>
    </main>
  ),
});

/** Every page inside it needs a signed-in User; anyone else is sent to sign in. */
const signedInRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "signed-in",
  component: function SignedInRouteComponent() {
    const { leave } = signedInRoute.useRouteContext();
    return <SignedInLayout leave={leave} />;
  },
});

/**
 * The Relationships the Companies list is filtered to, as a Relationship shortcut opens it (#103).
 * One value or several; any that isn't one is left out.
 */
function relationshipSearch(search: Record<string, unknown>): {
  relationship?: RelationshipFilterValue[];
} {
  const raw = search["relationship"];
  const relationship = (Array.isArray(raw) ? raw : [raw]).flatMap((value) => {
    const parsed = relationshipFilterSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  return relationship.length === 0 ? {} : { relationship };
}

const companiesRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/",
  validateSearch: relationshipSearch,
  component: function CompaniesRouteComponent() {
    const { relationship = [] } = companiesRoute.useSearch();
    const navigate = useNavigate();
    return (
      <CompaniesPage
        relationship={relationship}
        onRelationshipChange={(value) => {
          void navigate({
            to: "/",
            search: value.length === 0 ? {} : { relationship: value },
            replace: true,
          });
        }}
      />
    );
  },
});

/**
 * The Deal, Contract, Follow-up or Interaction a Company's page shows, opening its tab: as a link
 * from the Company's History names the cause of a Relationship change, or a search result its
 * record.
 */
function shownSearch(search: Record<string, unknown>): {
  deal?: string;
  contract?: string;
  followUp?: string;
  interaction?: string;
} {
  const deal = idSchema.safeParse(search["deal"]);
  if (deal.success) return { deal: deal.data };
  const followUp = idSchema.safeParse(search["followUp"]);
  if (followUp.success) return { followUp: followUp.data };
  const contract = idSchema.safeParse(search["contract"]);
  if (contract.success) return { contract: contract.data };
  const interaction = idSchema.safeParse(search["interaction"]);
  return interaction.success ? { interaction: interaction.data } : {};
}

const companyRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/companies/$companyId",
  validateSearch: shownSearch,
  params: {
    parse: (raw) => ({ companyId: idSchema.parse(raw.companyId) }),
    stringify: (params) => ({ companyId: params.companyId }),
  },
  component: function CompanyRouteComponent() {
    const { companyId } = companyRoute.useParams();
    const shown = companyRoute.useSearch();
    return <CompanyPage key={companyId} companyId={companyId} shown={shown} />;
  },
});

const contactPersonRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/contact-persons/$contactPersonId",
  params: {
    parse: (raw) => ({ contactPersonId: idSchema.parse(raw.contactPersonId) }),
    stringify: (params) => ({ contactPersonId: params.contactPersonId }),
  },
  component: function ContactPersonRouteComponent() {
    const { contactPersonId } = contactPersonRoute.useParams();
    return <ContactPersonPage key={contactPersonId} contactPersonId={contactPersonId} />;
  },
});

/** The User whose Interactions a page lists, when it isn't the signed-in User. */
function userSearch(search: Record<string, unknown>): { user?: string } {
  const user = idSchema.safeParse(search["user"]);
  return user.success ? { user: user.data } : {};
}

/** "My Interactions": the signed-in User's, or with `user` another User's. */
const interactionsRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/interactions",
  validateSearch: userSearch,
  component: function InteractionsRouteComponent() {
    const { user } = interactionsRoute.useSearch();
    return <InteractionsPage userId={user} />;
  },
});

/** The Unanswered Interactions the signed-in User took part in, or with `user` another User. */
const unansweredRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/unanswered",
  validateSearch: userSearch,
  component: function UnansweredRouteComponent() {
    const { user } = unansweredRoute.useSearch();
    return <InteractionsPage userId={user} unanswered />;
  },
});

/** "My Follow-ups": the signed-in User's, or with `user` another User's. */
const followUpsRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/follow-ups",
  validateSearch: userSearch,
  component: function FollowUpsRouteComponent() {
    const { user } = followUpsRoute.useSearch();
    return <FollowUpsPage userId={user} />;
  },
});

/** Pages that send the User back where they were keep that path in `returnTo`. */
function returnToSearch(search: Record<string, unknown>): { returnTo?: string } {
  return typeof search["returnTo"] === "string" ? { returnTo: search["returnTo"] } : {};
}

/**
 * Where the Archived view opens: on the tab of a `kind` of record, its search box (where the tab
 * has one) holding `search`. An archived search result opens it so.
 */
function archivedSearch(search: Record<string, unknown>): { kind?: SearchKind; search?: string } {
  const kind = searchKindSchema.safeParse(search["kind"]);
  return {
    ...(kind.success ? { kind: kind.data } : {}),
    ...(typeof search["search"] === "string" ? { search: search["search"] } : {}),
  };
}

/** The Archived view, for Admins and Owners: archived records, their History, and restoring them. */
const archivedRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/archived",
  validateSearch: archivedSearch,
  component: function ArchivedRouteComponent() {
    const { kind, search } = archivedRoute.useSearch();
    return <ArchivedPage key={`${kind ?? ""}:${search ?? ""}`} kind={kind} search={search} />;
  },
});

/** The Stage the pipeline is filtered to, as a Stage shortcut opens it (#103). */
function stageSearch(search: Record<string, unknown>): { stage?: string } {
  const stage = idSchema.safeParse(search["stage"]);
  return stage.success ? { stage: stage.data } : {};
}

/** The pipeline: open Deals by Stage, and won and lost ones; with `stage`, one Stage's. */
const pipelineRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/pipeline",
  validateSearch: stageSearch,
  component: function PipelineRouteComponent() {
    const { stage } = pipelineRoute.useSearch();
    return <PipelinePage stageId={stage} />;
  },
});

/**
 * The search results page's query, kind and whether archived records are included; a kind it
 * doesn't know is left out, and so is `includeArchived` unless it is true.
 */
function searchPageSearch(search: Record<string, unknown>): {
  q: string;
  type?: SearchKind;
  includeArchived?: true;
} {
  const q = typeof search["q"] === "string" ? search["q"] : "";
  const type = searchKindSchema.safeParse(search["type"]);
  const includeArchived = search["includeArchived"];
  return {
    q,
    ...(type.success ? { type: type.data } : {}),
    ...(includeArchived === true || includeArchived === "true" ? { includeArchived: true } : {}),
  };
}

/** The search results page: every match of one kind, with a tab per kind. */
const searchRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/search",
  validateSearch: searchPageSearch,
  component: function SearchRouteComponent() {
    const { q, type, includeArchived } = searchRoute.useSearch();
    return <SearchPage q={q} type={type} includeArchived={includeArchived === true} />;
  },
});

/** The Product the Catalogue shows, retired or not: as an Admin opens it from Search. */
function productSearch(search: Record<string, unknown>): { product?: string } {
  const product = idSchema.safeParse(search["product"]);
  return product.success ? { product: product.data } : {};
}

/** Admin settings, for Admins only: the Catalogue that Deals and Contracts draw on. */
const adminRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/admin",
  validateSearch: productSearch,
  component: function AdminRouteComponent() {
    const { product } = adminRoute.useSearch();
    return <AdminSettingsPage key={product} shownProduct={product} />;
  },
});

/** A Product, read-only: as a Member opens it from Search. Admins keep it in Admin settings. */
const productRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/products/$productId",
  params: {
    parse: (raw) => ({ productId: idSchema.parse(raw.productId) }),
    stringify: (params) => ({ productId: params.productId }),
  },
  component: function ProductRouteComponent() {
    const { productId } = productRoute.useParams();
    return <ProductPage key={productId} productId={productId} />;
  },
});

/** A Supply: what the Team buys of it from each Supplier, and its History. */
const supplyRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/supplies/$supplyId",
  params: {
    parse: (raw) => ({ supplyId: idSchema.parse(raw.supplyId) }),
    stringify: (params) => ({ supplyId: params.supplyId }),
  },
  component: function SupplyRouteComponent() {
    const { supplyId } = supplyRoute.useParams();
    return <SupplyPage key={supplyId} supplyId={supplyId} />;
  },
});

const devSignInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dev-sign-in",
  validateSearch: returnToSearch,
  component: function DevSignInRouteComponent() {
    const { returnTo } = devSignInRoute.useSearch();
    return <DevSignInPage returnTo={returnTo} />;
  },
});

const signedOutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signed-out",
  component: SignedOutPage,
});

const noAccessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/no-access",
  component: NoAccessPage,
});

const signInFailedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in-failed",
  validateSearch: returnToSearch,
  component: function SignInFailedRouteComponent() {
    const { returnTo } = signInFailedRoute.useSearch();
    return <SignInFailedPage returnTo={returnTo} />;
  },
});

const routeTree = rootRoute.addChildren([
  signedInRoute.addChildren([
    companiesRoute,
    companyRoute,
    contactPersonRoute,
    interactionsRoute,
    unansweredRoute,
    followUpsRoute,
    pipelineRoute,
    archivedRoute,
    adminRoute,
    productRoute,
    supplyRoute,
    searchRoute,
  ]),
  devSignInRoute,
  signedOutRoute,
  noAccessRoute,
  signInFailedRoute,
]);

export function createAppRouter(
  context: Partial<RouterContext> = {},
): ReturnType<typeof createRouter<typeof routeTree>> {
  return createRouter({
    routeTree,
    context: {
      leave:
        context.leave ??
        ((url) => {
          window.location.assign(url);
        }),
    },
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

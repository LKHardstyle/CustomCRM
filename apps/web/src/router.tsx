import { idSchema } from "@customcrm/shared";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
  Outlet,
} from "@tanstack/react-router";
import { SignedInLayout } from "./components/SignedInLayout.tsx";
import { CompaniesPage } from "./pages/CompaniesPage.tsx";
import { CompanyPage } from "./pages/CompanyPage.tsx";
import { DevSignInPage } from "./pages/DevSignInPage.tsx";
import { SignedOutPage } from "./pages/SignedOutPage.tsx";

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

const companiesRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/",
  component: CompaniesPage,
});

const companyRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/companies/$companyId",
  params: {
    parse: (raw) => ({ companyId: idSchema.parse(raw.companyId) }),
    stringify: (params) => ({ companyId: params.companyId }),
  },
  component: function CompanyRouteComponent() {
    const { companyId } = companyRoute.useParams();
    return <CompanyPage key={companyId} companyId={companyId} />;
  },
});

const devSignInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dev-sign-in",
  validateSearch: (search: Record<string, unknown>): { returnTo?: string } =>
    typeof search["returnTo"] === "string" ? { returnTo: search["returnTo"] } : {},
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

const routeTree = rootRoute.addChildren([
  signedInRoute.addChildren([companiesRoute, companyRoute]),
  devSignInRoute,
  signedOutRoute,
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

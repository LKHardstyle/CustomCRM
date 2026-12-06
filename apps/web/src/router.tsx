import { createRootRoute, createRoute, createRouter, Link, Outlet } from "@tanstack/react-router";
import { idSchema } from "@customcrm/shared";
import { CompaniesPage } from "./pages/CompaniesPage.tsx";
import { CompanyPage } from "./pages/CompanyPage.tsx";

const rootRoute = createRootRoute({
  component: () => (
    <>
      <nav className="topbar">
        <Link to="/" className="brand">
          CustomCRM
        </Link>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  ),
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
    <p>
      Page not found. <Link to="/">Go to companies</Link>
    </p>
  ),
});

const companiesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: CompaniesPage,
});

const companyRoute = createRoute({
  getParentRoute: () => rootRoute,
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

const routeTree = rootRoute.addChildren([companiesRoute, companyRoute]);

export function createAppRouter(): ReturnType<typeof createRouter<typeof routeTree>> {
  return createRouter({ routeTree });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

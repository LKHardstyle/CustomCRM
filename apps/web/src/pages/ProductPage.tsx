import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { api } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { formatPrice } from "../money.ts";

/**
 * A Product, read-only, for every User: its name, its price and whether it is retired. A Member
 * opens it from Search; Admins keep Products in Admin settings. Read from the Products list, retired
 * ones included, which every User may read.
 */
export function ProductPage({ productId }: { productId: string }): ReactElement {
  const products = useQuery({
    // The key Admin settings uses for the same list, so that changes there show here.
    queryKey: ["catalogue", "products", { includeRetired: true }],
    queryFn: ({ signal }) => api.listProducts({ includeRetired: true }, signal),
  });

  if (products.isPending) return <p>Loading…</p>;
  const product = products.data?.items.find((item) => item.id === productId);
  if (products.isError || product === undefined) {
    return (
      <section>
        <ErrorMessage
          message={products.isError ? "Could not load." : "This Product doesn't exist."}
        />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }

  return (
    <section>
      <header className="page-header">
        <h1>{product.name}</h1>
      </header>
      <dl>
        <dt>Price</dt>
        <dd>{formatPrice(product.price, products.data.currency)}</dd>
        <dt>Status</dt>
        <dd>{product.retired ? "Retired" : "Active"}</dd>
      </dl>
    </section>
  );
}

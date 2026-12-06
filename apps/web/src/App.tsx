import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { fetchHealth } from "./api.ts";

export function App(): ReactElement {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: ({ signal }) => fetchHealth(signal),
  });

  let status: string;
  if (health.isPending) status = "Checking…";
  else if (health.isError || health.data.status !== "ok") status = "Unavailable";
  else status = "Online";

  return (
    <main>
      <h1>CustomCRM</h1>
      <p>
        Server status: <output aria-live="polite">{status}</output>
      </p>
    </main>
  );
}

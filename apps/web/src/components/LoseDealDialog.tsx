import type { Deal } from "@customcrm/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { failureMessage } from "../forms.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";

/**
 * Asks before losing an open Deal, which can't be undone, and loses it with the version it was
 * loaded at. Stays open to show a failure; one who may not lose it is told to ask an Owner.
 */
export function LoseDealDialog({
  deal,
  onClose,
}: {
  deal: Deal;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const lose = useMutation({
    mutationFn: () => api.loseDeal(deal.id, { version: deal.version }),
    // It leaves the pipeline, joins the won and lost Deals, adds to its History, and may change
    // its Company's Relationships.
    onSuccess: async () => {
      onClose();
      await Promise.all(
        ["deals", "history", "company", "companies"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: async (err) => {
      // Someone else changed or decided it meanwhile: show it as it is now.
      if (
        isApiProblem(err, "stale-version") ||
        isApiProblem(err, "deal-decided") ||
        isApiProblem(err, "not-found")
      ) {
        await queryClient.invalidateQueries({ queryKey: ["deals"] });
      }
    },
  });
  const message = isApiProblem(lose.error, "cannot-decide-deal")
    ? `Only an Owner of ${deal.company.name} or an Admin can lose its Deals. Ask an Owner.`
    : failureMessage(lose.error);

  return (
    <Dialog title="Lose this Deal?">
      <p>
        {deal.title} at {deal.company.name} leaves the pipeline for good. To try again later, open a
        new Deal.
      </p>
      <ErrorMessage message={message} />
      <div className="actions">
        <button
          type="button"
          className="danger"
          disabled={lose.isPending}
          onClick={() => {
            lose.mutate();
          }}
        >
          Lose deal
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

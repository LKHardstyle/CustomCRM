import type { ContractTerm, Deal } from "@customcrm/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { TERM_LABELS } from "../contracts.ts";
import { toFailure } from "../forms.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { Choice } from "./ProductLines.tsx";

/**
 * Wins an open Deal as a whole into a sales Contract, with the version it was loaded at: asks
 * whether the Contract is ongoing or one-time and the day it starts (the server's today if left
 * empty), and lists the lines it will have. Stays open to show a failure; one who may not win it
 * is told to ask an Owner.
 */
export function WinDealDialog({
  deal,
  onClose,
}: {
  deal: Deal;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [term, setTerm] = useState<ContractTerm>("ongoing");
  const [startDate, setStartDate] = useState("");
  const win = useMutation({
    mutationFn: () =>
      api.winDeal(deal.id, {
        version: deal.version,
        term,
        ...(startDate === "" ? {} : { startDate }),
      }),
    // It leaves the pipeline, joins the won and lost Deals, adds to its History, makes a Contract,
    // and may change its Company's Relationships.
    onSuccess: async () => {
      onClose();
      await Promise.all(
        ["deals", "contracts", "history", "company", "companies"].map((key) =>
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
  const failure = win.isError ? toFailure(win.error) : undefined;
  const message = isApiProblem(win.error, "cannot-decide-deal")
    ? `Only an Owner of ${deal.company.name} or an Admin can win its Deals. Ask an Owner.`
    : failure?.message;

  return (
    <Dialog title="Win this Deal?">
      <form
        noValidate
        aria-label="Win this Deal?"
        onSubmit={(event) => {
          event.preventDefault();
          win.mutate();
        }}
      >
        <p>
          {deal.title} at {deal.company.name} is won as a whole, and becomes a sales Contract for{" "}
          {deal.lines.map((line) => `${line.product.name} × ${String(line.quantity)}`).join(", ")}.
          If the Company didn&apos;t take all of it, cancel and edit the Deal first.
        </p>
        <Choice
          label="Term"
          value={term}
          options={[
            ["ongoing", TERM_LABELS.ongoing],
            ["one-time", TERM_LABELS["one-time"]],
          ]}
          onChange={(value) => {
            setTerm(value === "one-time" ? "one-time" : "ongoing");
          }}
        />
        <Field
          label="Start date"
          name="startDate"
          type="date"
          value={startDate}
          error={failure?.fields["startDate"]}
          onChange={setStartDate}
        />
        <p className="muted">Left empty, the Contract starts today.</p>
        <ErrorMessage message={message} />
        <div className="actions">
          <button type="submit" disabled={win.isPending}>
            Win deal
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

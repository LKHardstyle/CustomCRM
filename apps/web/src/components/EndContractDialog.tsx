import type { PartnershipContract } from "@customcrm/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { formatDueDate, localDate } from "../follow-ups.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { CONTRACT_CHANGED, invalidate } from "../invalidate.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";

/**
 * Ends a partnership Contract by hand on a day no earlier than its start date, today unless the
 * User chooses another, which may be a later day.
 */
export function EndContractDialog({
  contract,
  onClose,
}: {
  contract: PartnershipContract;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [endDate, setEndDate] = useState(() => localDate(new Date()));
  const [errors, setErrors] = useState<FieldErrors>({});

  const end = useMutation({
    mutationFn: () => api.endContract(contract.id, { version: contract.version, endDate }),
    onSuccess: async () => {
      await invalidate(queryClient, CONTRACT_CHANGED);
      onClose();
    },
    onError: (error) => {
      setErrors(toFailure(error).fields);
    },
  });

  function submit(): void {
    const found: FieldErrors = {};
    if (endDate === "") found["endDate"] = "Choose the day it ends.";
    else if (endDate < contract.startDate) {
      found["endDate"] = `It can't end before it starts (${formatDueDate(contract.startDate)}).`;
    }
    setErrors(found);
    if (Object.keys(found).length === 0) end.mutate();
  }

  const failure = end.isError ? toFailure(end.error) : undefined;

  return (
    <Dialog title="End Contract">
      <form
        noValidate
        aria-label="End Contract"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p>
          The partnership about {contract.about} stops making {contract.company.name} a Partner from
          the day it ends. It can&apos;t be changed afterwards.
        </p>
        <Field
          label="End date"
          name="endDate"
          type="date"
          required
          min={contract.startDate}
          value={endDate}
          error={errors["endDate"]}
          onChange={setEndDate}
        />
        <ErrorMessage message={failure?.message} />
        <div className="actions">
          <button type="submit" disabled={end.isPending}>
            End contract
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

import {
  PARTNERSHIP_TEXT_MAX_LENGTH,
  type ContractCreate,
  type ContractUpdate,
  type PartnershipContract,
} from "@customcrm/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { formatDueDate, localDate } from "../follow-ups.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { TextAreaField } from "./TextAreaField.tsx";

/** What saving or ending a Contract changes: its Company's Relationships, its list and History. */
const CHANGED = ["contracts", "history", "company"];

interface Values {
  startDate: string;
  about: string;
  accomplishes: string;
}

/** The checks the browser can make before sending, keyed by field. The API makes them too. */
function check(values: Values): FieldErrors {
  const errors: FieldErrors = {};
  if (values.startDate === "") errors["startDate"] = "Choose the day it started.";
  if (values.about.trim() === "") errors["about"] = "Say what the partnership is about.";
  if (values.accomplishes.trim() === "") {
    errors["accomplishes"] = "Say what the partnership accomplishes.";
  }
  return errors;
}

/**
 * The form that enters a partnership Contract at a Company, or edits one that hasn't ended
 * (`editing`): its start date, what the partnership is about and what it accomplishes. It has no
 * lines or Discount. `ContractDialog` shows it.
 */
export function PartnershipContractForm({
  company,
  editing,
  onClose,
}: {
  company: { id: string; name: string };
  editing?: PartnershipContract;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Values>(() => ({
    startDate: editing?.startDate ?? "",
    about: editing?.about ?? "",
    accomplishes: editing?.accomplishes ?? "",
  }));
  const [errors, setErrors] = useState<FieldErrors>({});

  const save = useMutation({
    mutationFn: (change: { enter: ContractCreate } | { edit: ContractUpdate; id: string }) =>
      "enter" in change
        ? api.enterContract(company.id, change.enter)
        : api.updateContract(change.id, change.edit),
    onSuccess: async () => {
      await Promise.all(CHANGED.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
      onClose();
    },
    onError: (error) => {
      setErrors(toFailure(error).fields);
    },
  });

  function submit(): void {
    const found = check(values);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (editing === undefined) {
      save.mutate({ enter: { kind: "partnership", ...values } });
    } else {
      save.mutate({ id: editing.id, edit: { version: editing.version, ...values } });
    }
  }

  const failure = save.isError ? toFailure(save.error) : undefined;
  const title = editing === undefined ? "Enter contract" : "Edit Contract";

  return (
    <>
      <form
        noValidate
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {editing === undefined ? null : <p>Partnership Contract with {company.name}</p>}
        <Field
          label="Start date"
          name="startDate"
          type="date"
          required
          value={values.startDate}
          error={errors["startDate"]}
          onChange={(startDate) => {
            setValues((v) => ({ ...v, startDate }));
          }}
        />
        <TextAreaField
          label="About"
          name="about"
          maxLength={PARTNERSHIP_TEXT_MAX_LENGTH}
          hint="What the partnership is about."
          value={values.about}
          error={errors["about"]}
          onChange={(about) => {
            setValues((v) => ({ ...v, about }));
          }}
        />
        <TextAreaField
          label="Accomplishes"
          name="accomplishes"
          maxLength={PARTNERSHIP_TEXT_MAX_LENGTH}
          hint="What it accomplishes for the Team and the partner."
          value={values.accomplishes}
          error={errors["accomplishes"]}
          onChange={(accomplishes) => {
            setValues((v) => ({ ...v, accomplishes }));
          }}
        />

        <ErrorMessage message={failure?.message} />
        <div className="actions">
          <button type="submit" disabled={save.isPending}>
            {editing === undefined ? "Enter contract" : "Save"}
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

/**
 * Ends a partnership Contract by hand on a day no earlier than its start date, today unless the
 * User chooses another. The API also refuses a day after today.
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
      await Promise.all(CHANGED.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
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

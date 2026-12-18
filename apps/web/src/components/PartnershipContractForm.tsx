import { PARTNERSHIP_TEXT_MAX_LENGTH, type PartnershipContract } from "@customcrm/shared";
import { useState, type ReactElement } from "react";
import { contractDialogTitle } from "../contracts.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { TextAreaField } from "./TextAreaField.tsx";
import { useSaveContract } from "./useSaveContract.ts";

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
  const [values, setValues] = useState<Values>(() => ({
    startDate: editing?.startDate ?? "",
    about: editing?.about ?? "",
    accomplishes: editing?.accomplishes ?? "",
  }));
  const [errors, setErrors] = useState<FieldErrors>({});

  const save = useSaveContract(company.id, { onSaved: onClose, onFieldErrors: setErrors });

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
  const title = contractDialogTitle(editing);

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

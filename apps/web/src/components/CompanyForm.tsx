import { companyCreateSchema, type Company, type CompanyCreate } from "@customcrm/shared";
import { useState, type ReactElement } from "react";
import { toFailure, validate, type FormFailure } from "../forms.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";

type Values = Required<{ [K in keyof CompanyCreate]: string }>;

const FIELDS: { key: keyof Values; label: string; type?: "url"; required?: boolean }[] = [
  { key: "name", label: "Name", required: true },
  { key: "legalName", label: "Legal name" },
  { key: "vatId", label: "VAT ID" },
  { key: "website", label: "Website", type: "url" },
  { key: "street", label: "Street" },
  { key: "postalCode", label: "Postal code" },
  { key: "city", label: "City" },
  { key: "countryCode", label: "Country (2 letters)" },
];

function initialValues(company?: Company): Values {
  return {
    name: company?.name ?? "",
    legalName: company?.legalName ?? "",
    vatId: company?.vatId ?? "",
    website: company?.website ?? "",
    street: company?.street ?? "",
    postalCode: company?.postalCode ?? "",
    city: company?.city ?? "",
    countryCode: company?.countryCode ?? "",
  };
}

interface Props {
  company?: Company;
  submitLabel: string;
  onSubmit: (values: CompanyCreate) => Promise<unknown>;
  onCancel?: () => void;
}

export function CompanyForm({ company, submitLabel, onSubmit, onCancel }: Props): ReactElement {
  const [values, setValues] = useState<Values>(() => initialValues(company));
  const [failure, setFailure] = useState<FormFailure>({ fields: {}, message: undefined });
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    const checked = validate(companyCreateSchema, values);
    if (!checked.ok) {
      setFailure(checked.failure);
      return;
    }
    setBusy(true);
    try {
      await onSubmit(checked.data);
      setFailure({ fields: {}, message: undefined });
      if (company === undefined) setValues(initialValues());
    } catch (error) {
      setFailure(toFailure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      aria-label={submitLabel}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid">
        {FIELDS.map((field) => (
          <Field
            key={field.key}
            name={field.key}
            label={field.label}
            type={field.type ?? "text"}
            required={field.required ?? false}
            value={values[field.key]}
            error={failure.fields[field.key]}
            onChange={(value) => {
              setValues((v) => ({ ...v, [field.key]: value }));
            }}
          />
        ))}
      </div>
      <ErrorMessage message={failure.message} />
      <div className="actions">
        <button type="submit" disabled={busy}>
          {submitLabel}
        </button>
        {onCancel === undefined ? null : (
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

import { employeeCreateSchema, type Employee, type EmployeeCreate } from "@customcrm/shared";
import { useState, type ReactElement } from "react";
import { toFailure, validate, type FormFailure } from "../forms.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";

type Values = Required<{ [K in keyof EmployeeCreate]: string }>;

const FIELDS: {
  key: keyof Values;
  label: string;
  type?: "email" | "tel";
  required?: boolean;
}[] = [
  { key: "firstName", label: "First name", required: true },
  { key: "lastName", label: "Last name", required: true },
  { key: "email", label: "Email", type: "email" },
  { key: "phone", label: "Phone", type: "tel" },
  { key: "jobTitle", label: "Job title" },
];

function initialValues(employee?: Employee): Values {
  return {
    firstName: employee?.firstName ?? "",
    lastName: employee?.lastName ?? "",
    email: employee?.email ?? "",
    phone: employee?.phone ?? "",
    jobTitle: employee?.jobTitle ?? "",
  };
}

interface Props {
  employee?: Employee;
  submitLabel: string;
  onSubmit: (values: EmployeeCreate) => Promise<unknown>;
  onCancel?: () => void;
}

export function EmployeeForm({ employee, submitLabel, onSubmit, onCancel }: Props): ReactElement {
  const [values, setValues] = useState<Values>(() => initialValues(employee));
  const [failure, setFailure] = useState<FormFailure>({ fields: {}, message: undefined });
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    const checked = validate(employeeCreateSchema, values);
    if (!checked.ok) {
      setFailure(checked.failure);
      return;
    }
    setBusy(true);
    try {
      await onSubmit(checked.data);
      setFailure({ fields: {}, message: undefined });
      if (employee === undefined) setValues(initialValues());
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

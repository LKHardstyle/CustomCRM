import { useId, type ReactElement } from "react";

interface FieldProps {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  type?: "text" | "search" | "email" | "tel" | "url" | "datetime-local" | "date";
  /** The latest value a datetime-local or date field offers. */
  max?: string | undefined;
  /** The earliest value a date field offers. */
  min?: string | undefined;
  required?: boolean;
  autoComplete?: string;
}

export function Field({
  label,
  name,
  value,
  onChange,
  error,
  type = "text",
  required = false,
  autoComplete = "off",
  max,
  min,
}: FieldProps): ReactElement {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required ? " *" : ""}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        required={required}
        autoComplete={autoComplete}
        max={max}
        min={min}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {error === undefined ? null : (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

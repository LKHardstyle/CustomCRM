import {
  companyCreateSchema,
  type Company,
  type CompanyCreate,
  type Relationship,
} from "@customcrm/shared";
import { useState, type ReactElement } from "react";
import { toFailure, validate, type FormFailure } from "../forms.ts";
import { mayChangeOwners, ownerName } from "../owners.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { OwnerPicker } from "./OwnerPicker.tsx";
import { RelationshipPicker } from "./RelationshipPicker.tsx";

type Values = Required<{ [K in keyof Omit<CompanyCreate, "ownerIds" | "relationships">]: string }>;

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

/** The Company's Owners, by id, with how to name them. */
function initialOwners(company?: Company): Map<string, string> {
  return new Map((company?.owners ?? []).map((owner) => [owner.id, ownerName(owner)]));
}

export function CompanyForm({ company, submitLabel, onSubmit, onCancel }: Props): ReactElement {
  const me = useSignedInUser();
  const canChangeOwners = mayChangeOwners(me, company);
  const [values, setValues] = useState<Values>(() => initialValues(company));
  const [owners, setOwners] = useState<Map<string, string>>(() => initialOwners(company));
  const [relationships, setRelationships] = useState<Relationship[]>(() => [
    ...(company?.relationships ?? []),
  ]);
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
      // Only someone who may change the Owners sends them; everyone else leaves them as they are.
      const data = { ...checked.data, relationships };
      await onSubmit(canChangeOwners ? { ...data, ownerIds: [...owners.keys()] } : data);
      setFailure({ fields: {}, message: undefined });
      if (company === undefined) {
        setValues(initialValues());
        setOwners(initialOwners());
        setRelationships([]);
      }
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
      <RelationshipPicker
        value={relationships}
        onChange={setRelationships}
        error={failure.fields["relationships"]}
      />
      {canChangeOwners ? (
        <OwnerPicker
          me={me}
          initial={company?.owners ?? []}
          ticked={owners}
          onToggle={(id, name) => {
            setOwners((ticked) => {
              const next = new Map(ticked);
              if (!next.delete(id)) next.set(id, name);
              return next;
            });
          }}
          error={failure.fields["ownerIds"]}
        />
      ) : (
        <div className="field">
          <span>Owners</span>
          {company === undefined || company.owners.length === 0 ? (
            <p>None</p>
          ) : (
            <ul className="owners">
              {company.owners.map((owner) => (
                <li key={owner.id}>{ownerName(owner)}</li>
              ))}
            </ul>
          )}
          <p className="muted">Only an Admin or an Owner can change the Owners.</p>
        </div>
      )}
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

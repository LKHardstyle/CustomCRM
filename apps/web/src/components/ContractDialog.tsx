import type { Contract, ContractCreate, ContractTerm, ContractUpdate } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { KIND_LABELS, TERM_LABELS } from "../contracts.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import {
  checkLines,
  Choice,
  discountOf,
  linesToSend,
  linesValuesOf,
  newLines,
  offeredProducts,
  ProductLinesFields,
  type LinesValues,
} from "./ProductLines.tsx";
import {
  checkSupplyLines,
  newSupplyLines,
  SupplyLinesFields,
  supplyLinesToSend,
  supplyLinesValuesOf,
  type SupplyLinesValues,
} from "./SupplyLines.tsx";

/** A sales Contract's Product lines and a supplier Contract's Supply lines, both kept as typed. */
interface Values extends LinesValues, SupplyLinesValues {
  kind: Contract["kind"];
  term: ContractTerm;
  startDate: string;
}

/**
 * The checks the browser can make before sending, keyed by field. The API makes them too, and
 * also checks that the Products are still active. A new Contract needs a line; an ongoing one
 * being edited may lose all of them, which ends it; a one-time one keeps one.
 */
function check(values: Values, currency: string, editing: Contract | undefined): FieldErrors {
  const what = values.kind === "sales" ? "Product" : "Supply";
  const noLines =
    editing === undefined
      ? `Add at least one ${what}.`
      : editing.term === "one-time"
        ? `A one-time Contract keeps at least one ${what}.`
        : undefined;
  const errors =
    values.kind === "sales"
      ? checkLines(values, currency, noLines)
      : checkSupplyLines(values, currency, noLines);
  if (values.startDate === "") errors["startDate"] = "Choose the day it started.";
  return errors;
}

/**
 * Enters a sales or supplier Contract at a Company, or edits one that hasn't ended (`editing`): its
 * start date, lines and Discount, never its kind or term. When editing a sales Contract, the lines
 * are filled in as they are, Products retired since included: they may stay, at their line's
 * price. A supplier Contract's lines each carry the price agreed with the Supplier, which may
 * change. The subtotal, Discount and total are worked out as the User types, the same way the API
 * works them out.
 */
export function ContractDialog({
  company,
  editing,
  onClose,
}: {
  company: { id: string; name: string };
  editing?: Contract;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Values>(() => {
    if (editing === undefined) {
      return { kind: "sales", term: "ongoing", startDate: "", ...newSupplyLines(), ...newLines() };
    }
    const common = { kind: editing.kind, term: editing.term, startDate: editing.startDate };
    return editing.kind === "sales"
      ? {
          ...common,
          ...newSupplyLines(),
          ...linesValuesOf(editing.lines, editing.discount, editing.currency),
        }
      : {
          ...common,
          ...newLines(),
          ...supplyLinesValuesOf(editing.lines, editing.discount, editing.currency),
        };
  });
  const [errors, setErrors] = useState<FieldErrors>({});

  const products = useQuery({
    queryKey: ["products", { includeRetired: false }],
    queryFn: ({ signal }) => api.listProducts({ includeRetired: false }, signal),
  });
  const currency = editing?.currency ?? products.data?.currency ?? "EUR";
  const offered = offeredProducts(
    editing?.kind === "sales" ? editing.lines : [],
    products.data?.items,
  );
  const discount = discountOf(values, currency);

  const save = useMutation({
    mutationFn: (change: { enter: ContractCreate } | { edit: ContractUpdate; id: string }) =>
      "enter" in change
        ? api.enterContract(company.id, change.enter)
        : api.updateContract(change.id, change.edit),
    onSuccess: async () => {
      // A Contract changes the Company's Relationships, and its History.
      await Promise.all(
        ["contracts", "history", "company"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
      onClose();
    },
    onError: (error) => {
      setErrors(toFailure(error).fields);
    },
  });

  function submit(): void {
    const found = check(values, currency, editing);
    setErrors(found);
    if (Object.keys(found).length > 0 || !discount.ok) return;
    const common = { startDate: values.startDate, discount: discount.discount };
    if (values.kind === "sales") {
      const lines = linesToSend(values);
      if (editing === undefined) {
        save.mutate({ enter: { kind: "sales", term: values.term, ...common, lines } });
      } else {
        save.mutate({ id: editing.id, edit: { version: editing.version, ...common, lines } });
      }
    } else {
      const lines = supplyLinesToSend(values, currency);
      if (editing === undefined) {
        save.mutate({ enter: { kind: "supplier", term: values.term, ...common, lines } });
      } else {
        save.mutate({ id: editing.id, edit: { version: editing.version, ...common, lines } });
      }
    }
  }

  const failure = save.isError ? toFailure(save.error) : undefined;
  const title = editing === undefined ? "Enter contract" : "Edit Contract";

  return (
    <Dialog title={title}>
      <form
        noValidate
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p>
          {KIND_LABELS[values.kind]} Contract with {company.name}
        </p>
        {editing === undefined ? (
          <Choice
            label="Kind"
            value={values.kind}
            options={[
              ["sales", KIND_LABELS.sales],
              ["supplier", KIND_LABELS.supplier],
            ]}
            onChange={(kind) => {
              setValues((v) => ({ ...v, kind: kind === "supplier" ? "supplier" : "sales" }));
              setErrors({});
            }}
          />
        ) : null}
        {editing === undefined ? (
          <Choice
            label="Term"
            value={values.term}
            error={errors["term"]}
            options={[
              ["ongoing", TERM_LABELS.ongoing],
              ["one-time", TERM_LABELS["one-time"]],
            ]}
            onChange={(term) => {
              setValues((v) => ({ ...v, term: term === "one-time" ? "one-time" : "ongoing" }));
            }}
          />
        ) : null}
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
        {values.kind === "sales" ? (
          <ProductLinesFields
            values={values}
            update={(change) => {
              setValues((v) => ({ ...v, ...change(v) }));
            }}
            errors={errors}
            offered={offered}
            currency={currency}
            productsFailed={products.isError}
          />
        ) : (
          <SupplyLinesFields
            values={values}
            update={(change) => {
              setValues((v) => ({ ...v, ...change(v) }));
            }}
            errors={errors}
            currency={currency}
          />
        )}
        {editing?.term === "ongoing" &&
        (values.kind === "sales" ? values.lines : values.supplyLines).length === 0 ? (
          <p className="muted">
            Saving with no {values.kind === "sales" ? "Products" : "Supplies"} ends this Contract
            today.
          </p>
        ) : null}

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
    </Dialog>
  );
}

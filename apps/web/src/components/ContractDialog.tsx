import type {
  Contract,
  ContractCreate,
  ContractTerm,
  ContractUpdate,
  SalesContract,
  SupplierContract,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { KIND_LABELS, TERM_LABELS } from "../contracts.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { PartnershipContractForm } from "./PartnershipContractDialog.tsx";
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

/** The kinds of Contract that have lines: sales (Products) and supplier (Supplies). */
type LinedKind = "sales" | "supplier";

/** A sales Contract's Product lines and a supplier Contract's Supply lines, both kept as typed. */
interface Values extends LinesValues, SupplyLinesValues {
  term: ContractTerm;
  startDate: string;
}

/**
 * The checks the browser can make before sending, keyed by field. The API makes them too, and
 * also checks that the Products are still active. A new Contract needs a line; an ongoing one
 * being edited may lose all of them, which ends it; a one-time one keeps one.
 */
function check(
  kind: LinedKind,
  values: Values,
  currency: string,
  editing: SalesContract | SupplierContract | undefined,
): FieldErrors {
  const what = kind === "sales" ? "Product" : "Supply";
  const noLines =
    editing === undefined
      ? `Add at least one ${what}.`
      : editing.term === "one-time"
        ? `A one-time Contract keeps at least one ${what}.`
        : undefined;
  const errors =
    kind === "sales"
      ? checkLines(values, currency, noLines)
      : checkSupplyLines(values, currency, noLines);
  if (values.startDate === "") errors["startDate"] = "Choose the day it started.";
  return errors;
}

/** The kind a User chose, as the Kind choice gives it. */
function kindOf(chosen: string): Contract["kind"] {
  return chosen === "supplier" || chosen === "partnership" ? chosen : "sales";
}

/**
 * Enters a Contract at a Company, choosing its kind first (sales, supplier or partnership), or
 * edits one that hasn't ended (`editing`), whose kind never changes.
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
  const [kind, setKind] = useState<Contract["kind"]>("sales");
  if (editing !== undefined) {
    return (
      <Dialog title="Edit Contract">
        {editing.kind === "partnership" ? (
          <PartnershipContractForm company={company} editing={editing} onClose={onClose} />
        ) : (
          <LinedContractForm
            company={company}
            kind={editing.kind}
            editing={editing}
            onClose={onClose}
          />
        )}
      </Dialog>
    );
  }
  return (
    <Dialog title="Enter contract">
      <p>
        {KIND_LABELS[kind]} Contract with {company.name}
      </p>
      <Choice
        label="Kind"
        value={kind}
        options={[
          ["sales", KIND_LABELS.sales],
          ["supplier", KIND_LABELS.supplier],
          ["partnership", KIND_LABELS.partnership],
        ]}
        onChange={(chosen) => {
          setKind(kindOf(chosen));
        }}
      />
      {kind === "partnership" ? (
        <PartnershipContractForm company={company} onClose={onClose} />
      ) : (
        // One form for both lined kinds, so that switching between them keeps what was typed.
        <LinedContractForm company={company} kind={kind} onClose={onClose} />
      )}
    </Dialog>
  );
}

/**
 * The form that enters a sales or supplier Contract at a Company, or edits one that hasn't ended
 * (`editing`): its start date, lines and Discount, never its kind or term. When editing a sales
 * Contract, the lines are filled in as they are, Products retired since included: they may stay,
 * at their line's price. A supplier Contract's lines each carry the price agreed with the
 * Supplier, which may change. The subtotal, Discount and total are worked out as the User types,
 * the same way the API works them out.
 */
function LinedContractForm({
  company,
  kind,
  editing,
  onClose,
}: {
  company: { id: string; name: string };
  kind: LinedKind;
  editing?: SalesContract | SupplierContract;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Values>(() => {
    if (editing === undefined) {
      return { term: "ongoing", startDate: "", ...newSupplyLines(), ...newLines() };
    }
    const common = { term: editing.term, startDate: editing.startDate };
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
  // The problems found, for the kind they were found for: another kind's don't show.
  const [found, setFound] = useState<{ kind: LinedKind; errors: FieldErrors }>({
    kind,
    errors: {},
  });
  const errors = found.kind === kind ? found.errors : {};
  const setErrors = (fields: FieldErrors) => {
    setFound({ kind, errors: fields });
  };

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
    const problems = check(kind, values, currency, editing);
    setErrors(problems);
    if (Object.keys(problems).length > 0 || !discount.ok) return;
    const common = { startDate: values.startDate, discount: discount.discount };
    if (kind === "sales") {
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
    <>
      <form
        noValidate
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {editing === undefined ? null : (
          <p>
            {KIND_LABELS[kind]} Contract with {company.name}
          </p>
        )}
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
        {kind === "sales" ? (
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
        (kind === "sales" ? values.lines : values.supplyLines).length === 0 ? (
          <p className="muted">
            Saving with no {kind === "sales" ? "Products" : "Supplies"} ends this Contract today.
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
    </>
  );
}

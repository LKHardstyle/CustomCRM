import type {
  Contract,
  ContractCreate,
  ContractTerm,
  ContractUpdate,
  SalesContract,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { TERM_LABELS } from "../contracts.ts";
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

interface Values extends LinesValues {
  term: ContractTerm;
  startDate: string;
}

/**
 * The checks the browser can make before sending, keyed by field. The API makes them too, and
 * also checks that the Products are still active. A new Contract needs a line; an ongoing one
 * being edited may lose all of them, which ends it; a one-time one keeps one.
 */
function check(values: Values, currency: string, editing: SalesContract | undefined): FieldErrors {
  const noLines =
    editing === undefined
      ? "Add at least one Product."
      : editing.term === "one-time"
        ? "A one-time Contract keeps at least one Product."
        : undefined;
  const errors = checkLines(values, currency, noLines);
  if (values.startDate === "") errors["startDate"] = "Choose the day it started.";
  return errors;
}

/**
 * Enters a Contract at a Company, choosing its kind first, or edits one that hasn't ended
 * (`editing`), whose kind never changes.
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
        {editing.kind === "sales" ? (
          <SalesContractForm company={company} editing={editing} onClose={onClose} />
        ) : (
          <PartnershipContractForm company={company} editing={editing} onClose={onClose} />
        )}
      </Dialog>
    );
  }
  return (
    <Dialog title="Enter contract">
      <p>Contract with {company.name}</p>
      <Choice
        label="Kind"
        value={kind}
        options={[
          ["sales", "Sales"],
          ["partnership", "Partnership"],
        ]}
        onChange={(chosen) => {
          setKind(chosen === "partnership" ? "partnership" : "sales");
        }}
      />
      {kind === "sales" ? (
        <SalesContractForm company={company} onClose={onClose} />
      ) : (
        <PartnershipContractForm company={company} onClose={onClose} />
      )}
    </Dialog>
  );
}

/**
 * The form that enters a sales Contract at a Company, or edits one that hasn't ended (`editing`):
 * its start date, lines and Discount, never its term. When editing, the lines are filled in as they are, Products
 * retired since included: they may stay, at their line's price. The subtotal, Discount and total
 * are worked out as the User types, the same way the API works them out.
 */
function SalesContractForm({
  company,
  editing,
  onClose,
}: {
  company: { id: string; name: string };
  editing?: SalesContract;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Values>(() =>
    editing === undefined
      ? { term: "ongoing", startDate: "", ...newLines() }
      : {
          term: editing.term,
          startDate: editing.startDate,
          ...linesValuesOf(editing.lines, editing.discount, editing.currency),
        },
  );
  const [errors, setErrors] = useState<FieldErrors>({});

  const products = useQuery({
    queryKey: ["products", { includeRetired: false }],
    queryFn: ({ signal }) => api.listProducts({ includeRetired: false }, signal),
  });
  const currency = editing?.currency ?? products.data?.currency ?? "EUR";
  const offered = offeredProducts(editing?.lines ?? [], products.data?.items);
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
    const fields = {
      startDate: values.startDate,
      lines: linesToSend(values),
      discount: discount.discount,
    };
    if (editing === undefined) {
      save.mutate({ enter: { kind: "sales", term: values.term, ...fields } });
    } else {
      save.mutate({ id: editing.id, edit: { version: editing.version, ...fields } });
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
        {editing === undefined ? null : <p>Sales Contract with {company.name}</p>}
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
        {editing?.term === "ongoing" && values.lines.length === 0 ? (
          <p className="muted">Saving with no Products ends this Contract today.</p>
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

import { lineAmount, type Supply, type SupplyLine } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { parseQuantity } from "../deals.ts";
import { failureMessage, type FieldErrors } from "../forms.ts";
import { formatPrice, parsePrice, priceInput } from "../money.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import {
  checkDiscount,
  DiscountFields,
  discountValuesOf,
  noDiscount,
  type LinesValues,
} from "./ProductLines.tsx";

/*
 * The Supply lines and Discount of a supplier Contract as a form holds them, and the part of the
 * form that edits them: a Supply picked by any of its names, a quantity and the price agreed with
 * the Supplier, with the subtotal, Discount and total worked out as the User types.
 */

/** A Supply as a line shows it. */
type LineSupply = Pick<Supply, "id" | "name" | "unit">;

/** A line as the form holds it: the Supply chosen (null for none yet), quantity and price typed. */
export interface SupplyLineValues {
  /** Tells the rows apart while they are added and removed. */
  key: number;
  supply: LineSupply | null;
  quantity: string;
  /** In the major unit ("4.50"), as typed. */
  price: string;
}

export type SupplyLinesValues = Pick<LinesValues, "discountKind" | "discountValue"> & {
  supplyLines: readonly SupplyLineValues[];
};

let nextKey = 0;
const newSupplyLine = (supply: LineSupply | null = null, quantity = "1", price = "") => ({
  key: nextKey++,
  supply,
  quantity,
  price,
});

/** One empty line and no Discount: what a new supplier Contract starts with. */
export const newSupplyLines = (): SupplyLinesValues => ({
  supplyLines: [newSupplyLine()],
  ...noDiscount(),
});

/** The form's values for a supplier Contract's lines and Discount. */
export function supplyLinesValuesOf(
  lines: readonly SupplyLine[],
  discount: Parameters<typeof discountValuesOf>[0],
  currency: string,
): SupplyLinesValues {
  return {
    supplyLines: lines.map((line) =>
      newSupplyLine(line.supply, String(line.quantity), priceInput(line.price, currency)),
    ),
    ...discountValuesOf(discount, currency),
  };
}

/** A line's price typed, in the minor unit, or why it can't be one. */
function linePrice(
  text: string,
  currency: string,
): { ok: true; minor: number } | { ok: false; message: string } {
  if (text.trim() === "") return { ok: false, message: "Enter the agreed price" };
  return parsePrice(text, currency);
}

/**
 * The checks the browser can make on the Supply lines and Discount before sending, keyed by field
 * (`line-0-supply`, `line-0-quantity`, `line-0-price`, `lines`, `discount`). `noLines` is the
 * message for no lines at all, or undefined where no lines is allowed.
 */
export function checkSupplyLines(
  values: SupplyLinesValues,
  currency: string,
  noLines: string | undefined,
): FieldErrors {
  const errors: FieldErrors = {};
  if (values.supplyLines.length === 0 && noLines !== undefined) errors["lines"] = noLines;
  const chosen = new Set<string>();
  values.supplyLines.forEach((line, index) => {
    const at = `line-${String(index)}`;
    if (line.supply === null) errors[`${at}-supply`] = "Choose a Supply.";
    else if (chosen.has(line.supply.id)) errors[`${at}-supply`] = "This Supply is on another line.";
    if (line.supply !== null) chosen.add(line.supply.id);
    const quantity = parseQuantity(line.quantity);
    if (!quantity.ok) errors[`${at}-quantity`] = quantity.message;
    const price = linePrice(line.price, currency);
    if (!price.ok) errors[`${at}-price`] = price.message;
  });
  return { ...errors, ...checkDiscount(values, currency) };
}

/** The lines as the API takes them; call once `checkSupplyLines` has found nothing. */
export function supplyLinesToSend(
  values: SupplyLinesValues,
  currency: string,
): { supplyId: string; quantity: number; price: number }[] {
  return values.supplyLines.map((line) => {
    const quantity = parseQuantity(line.quantity);
    const price = linePrice(line.price, currency);
    return {
      supplyId: line.supply?.id ?? "",
      quantity: quantity.ok ? quantity.quantity : 0,
      price: price.ok ? price.minor : 0,
    };
  });
}

/** "Printer paper (box)": a Supply as the picker names it. */
const supplyLabel = (supply: LineSupply): string => `${supply.name} (${supply.unit})`;

/**
 * The lines (a Supply, a quantity and a price each, showing its amount), the Discount and the
 * totals, as the User types them.
 */
export function SupplyLinesFields({
  values,
  update,
  errors,
  currency,
}: {
  values: SupplyLinesValues;
  /** Changes the values from what they are now. */
  update: (change: (values: SupplyLinesValues) => Partial<SupplyLinesValues>) => void;
  errors: FieldErrors;
  currency: string;
}): ReactElement {
  const amounts = values.supplyLines.map((line) => {
    const quantity = parseQuantity(line.quantity);
    const price = linePrice(line.price, currency);
    return price.ok && quantity.ok ? lineAmount(price.minor, quantity.text) : undefined;
  });
  const setLine = (key: number, change: Partial<SupplyLineValues>): void => {
    update((v) => ({
      supplyLines: v.supplyLines.map((line) => (line.key === key ? { ...line, ...change } : line)),
    }));
  };

  return (
    <>
      <fieldset className="lines">
        <legend>Supplies *</legend>
        {values.supplyLines.map((line, index) => {
          const at = `line-${String(index)}`;
          const n = String(index + 1);
          const amount = amounts[index];
          return (
            <div key={line.key} className="line">
              <SupplyPicker
                label={`Supply ${n}`}
                chosen={line.supply}
                error={errors[`${at}-supply`]}
                onChoose={(supply) => {
                  setLine(line.key, { supply });
                }}
              />
              <Field
                label={`Quantity ${n}`}
                name={`quantity-${n}`}
                value={line.quantity}
                error={errors[`${at}-quantity`]}
                onChange={(quantity) => {
                  setLine(line.key, { quantity });
                }}
              />
              <Field
                label={`Price ${n}`}
                name={`price-${n}`}
                value={line.price}
                error={errors[`${at}-price`]}
                onChange={(price) => {
                  setLine(line.key, { price });
                }}
              />
              <p className="muted">
                {amount === undefined ? "–" : formatPrice(Number(amount), currency)}
              </p>
              <button
                type="button"
                className="secondary"
                aria-label={`Remove line ${n}`}
                onClick={() => {
                  update((v) => ({ supplyLines: v.supplyLines.filter((l) => l.key !== line.key) }));
                }}
              >
                Remove
              </button>
            </div>
          );
        })}
        <ErrorMessage message={errors["lines"]} />
        <button
          type="button"
          className="secondary"
          onClick={() => {
            update((v) => ({ supplyLines: [...v.supplyLines, newSupplyLine()] }));
          }}
        >
          Add line
        </button>
      </fieldset>

      <DiscountFields
        values={values}
        update={update}
        errors={errors}
        currency={currency}
        amounts={amounts}
      />
    </>
  );
}

/** The Supplies whose names contain `search`, while there is one to search for. */
function useSupplySearch(search: string) {
  const text = search.trim();
  return useQuery({
    queryKey: ["supplies", { search: text }],
    queryFn: ({ signal }) => api.listSupplies({ search: text, limit: 10 }, signal),
    enabled: text !== "",
  });
}

/** "Printer paper (box), also A4 paper": a Supply as search results show it. */
function resultLabel(supply: Supply): string {
  return supply.otherNames.length === 0
    ? supplyLabel(supply)
    : `${supplyLabel(supply)}, also ${supply.otherNames.join(", ")}`;
}

/**
 * Picks a Supply by any of its names. When what was typed names no Supply, it offers **Add
 * Supply** (a new Supply under that name, with a unit) and **Add as another name** (of a Supply
 * found by another name). Only Owners and Admins see the form it sits in, and the API lets them.
 */
function SupplyPicker({
  label,
  chosen,
  error,
  onChoose,
}: {
  label: string;
  chosen: LineSupply | null;
  error: string | undefined;
  onChoose: (supply: LineSupply | null) => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<"search" | "adding" | "naming">("search");
  const [unit, setUnit] = useState("");
  const [unitError, setUnitError] = useState<string | undefined>();
  const [owner, setOwner] = useState("");
  const found = useSupplySearch(search);
  const owners = useSupplySearch(mode === "naming" ? owner : "");
  const name = search.trim();

  const choose = async (supply: Supply): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["supplies"] });
    setSearch("");
    setMode("search");
    onChoose(supply);
  };
  const add = useMutation({
    mutationFn: () => api.addSupply({ name, unit }),
    onSuccess: choose,
  });
  const addName = useMutation({
    mutationFn: (supply: Supply) =>
      api.addSupplyNames(supply.id, { version: supply.version, addNames: [name] }),
    onSuccess: choose,
  });

  if (chosen !== null) {
    return (
      <div className="field">
        <span>{label}</span>
        <p>{supplyLabel(chosen)}</p>
        <button
          type="button"
          className="secondary"
          aria-label={`Change ${label}`}
          onClick={() => {
            onChoose(null);
          }}
        >
          Change
        </button>
      </div>
    );
  }

  const exact = found.data?.items.some((supply) =>
    [supply.name, ...supply.otherNames].some((other) => other.toLowerCase() === name.toLowerCase()),
  );

  return (
    <div className="supply-picker">
      <Field
        label={label}
        name={label}
        type="search"
        value={search}
        error={error}
        onChange={(value) => {
          setSearch(value);
          setMode("search");
        }}
      />
      {mode === "search" ? (
        <>
          <ErrorMessage message={found.isError ? "Could not search the Supplies." : undefined} />
          <ul className="choices">
            {found.data?.items.map((supply) => (
              <li key={supply.id}>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    onChoose(supply);
                    setSearch("");
                  }}
                >
                  {resultLabel(supply)}
                </button>
              </li>
            ))}
          </ul>
          {name !== "" && found.isSuccess && exact !== true ? (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setMode("adding");
                }}
              >
                Add Supply
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setOwner("");
                  setMode("naming");
                }}
              >
                Add as another name
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {mode === "adding" ? (
        <div className="subform">
          <Field
            label={`Unit of ${name}`}
            name="unit"
            value={unit}
            error={unitError}
            onChange={setUnit}
          />
          <ErrorMessage message={failureMessage(add.error)} />
          <div className="actions">
            <button
              type="button"
              disabled={add.isPending}
              onClick={() => {
                const missing = unit.trim() === "";
                setUnitError(missing ? "Enter its unit, such as piece or kg." : undefined);
                if (!missing) add.mutate();
              }}
            >
              Save Supply
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMode("search");
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {mode === "naming" ? (
        <div className="subform">
          <Field
            label="Another name of"
            name="owner"
            type="search"
            value={owner}
            onChange={setOwner}
          />
          <ul className="choices">
            {owners.data?.items.map((supply) => (
              <li key={supply.id}>
                <button
                  type="button"
                  className="secondary"
                  disabled={addName.isPending}
                  onClick={() => {
                    addName.mutate(supply);
                  }}
                >
                  {`Add “${name}” to ${supply.name}`}
                </button>
              </li>
            ))}
          </ul>
          <ErrorMessage message={failureMessage(addName.error)} />
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setMode("search");
            }}
          >
            Cancel
          </button>
        </div>
      ) : null}
    </div>
  );
}

import { lineAmount, totals, type DealLine, type Discount, type Product } from "@customcrm/shared";
import { useId, type ReactElement } from "react";
import { parsePercent, parseQuantity } from "../deals.ts";
import type { FieldErrors } from "../forms.ts";
import { formatPrice, parsePrice, priceInput } from "../money.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";

/*
 * The Product lines and Discount of a Deal or sales Contract as a form holds them, and the part of
 * the form that edits them, with the subtotal, Discount and total worked out as the User types,
 * the same way the API works them out.
 */

/** A line as the form holds it: the Product chosen ("" for none yet) and the quantity typed. */
export interface LineValues {
  /** Tells the rows apart while they are added and removed. */
  key: number;
  productId: string;
  quantity: string;
}

const DISCOUNT_KINDS = ["none", "percent", "amount"] as const satisfies readonly (
  "none" | Discount["kind"]
)[];
type DiscountKind = (typeof DISCOUNT_KINDS)[number];

/** The lines and Discount as the form holds them. */
export interface LinesValues {
  lines: readonly LineValues[];
  discountKind: DiscountKind;
  /** A percentage, or an amount in the major unit ("12.50"), as typed. */
  discountValue: string;
}

/** A Product the form offers: an active one at its price, or one already on it at its line's. */
export interface Offered {
  id: string;
  name: string;
  price: number;
  retired: boolean;
}

let nextKey = 0;
export const newLine = (productId = "", quantity = "1"): LineValues => ({
  key: nextKey++,
  productId,
  quantity,
});

/** One empty line and no Discount: what a new Deal or Contract starts with. */
export const newLines = (): LinesValues => ({
  lines: [newLine()],
  discountKind: "none",
  discountValue: "",
});

/** The form's values for lines and a Discount there are. */
export function linesValuesOf(
  lines: readonly DealLine[],
  discount: Discount | null,
  currency: string,
): LinesValues {
  return {
    lines: lines.map((line) => newLine(line.product.id, String(line.quantity))),
    discountKind: discount?.kind ?? "none",
    discountValue:
      discount === null
        ? ""
        : discount.kind === "percent"
          ? String(discount.value)
          : priceInput(discount.value, currency),
  };
}

/** The Discount the form holds, or why it can't be one. */
export function discountOf(
  values: LinesValues,
  currency: string,
): { ok: true; discount: Discount | null } | { ok: false; message: string } {
  switch (values.discountKind) {
    case "none":
      return { ok: true, discount: null };
    case "percent": {
      const parsed = parsePercent(values.discountValue);
      return parsed.ok ? { ok: true, discount: { kind: "percent", value: parsed.value } } : parsed;
    }
    case "amount": {
      const parsed = parsePrice(values.discountValue, currency);
      if (!parsed.ok) return parsed;
      if (parsed.minor === 0) return { ok: false, message: "Enter an amount above 0" };
      return { ok: true, discount: { kind: "amount", value: parsed.minor } };
    }
  }
}

/**
 * The checks the browser can make on the lines and Discount before sending, keyed by field
 * (`line-0-quantity` for a line's, `lines`, `discount`). `noLines` is the message for no lines at
 * all, or undefined where no lines is allowed.
 */
export function checkLines(
  values: LinesValues,
  currency: string,
  noLines: string | undefined,
): FieldErrors {
  const errors: FieldErrors = {};
  if (values.lines.length === 0 && noLines !== undefined) errors["lines"] = noLines;
  const chosen = new Set<string>();
  values.lines.forEach((line, index) => {
    const at = `line-${String(index)}`;
    if (line.productId === "") errors[`${at}-product`] = "Choose a Product.";
    else if (chosen.has(line.productId))
      errors[`${at}-product`] = "This Product is on another line.";
    chosen.add(line.productId);
    const quantity = parseQuantity(line.quantity);
    if (!quantity.ok) errors[`${at}-quantity`] = quantity.message;
  });
  const discount = discountOf(values, currency);
  if (!discount.ok) errors["discount"] = discount.message;
  return errors;
}

/** The lines as the API takes them; call once `checkLines` has found nothing. */
export function linesToSend(values: LinesValues): { productId: string; quantity: number }[] {
  return values.lines.map((line) => {
    const quantity = parseQuantity(line.quantity);
    return { productId: line.productId, quantity: quantity.ok ? quantity.quantity : 0 };
  });
}

/**
 * The Products a form offers: those already on it at their line's price, retired or not, then the
 * active ones not on it at today's price.
 */
export function offeredProducts(
  kept: readonly DealLine[],
  active: readonly Product[] | undefined,
): Offered[] {
  return [
    ...kept.map((line) => ({ ...line.product, price: line.price })),
    ...(active?.filter((product) => !kept.some((line) => line.product.id === product.id)) ?? []),
  ];
}

/**
 * The lines (a Product and a quantity each, showing its price and amount), the Discount and the
 * totals, as the User types them.
 */
export function ProductLinesFields({
  values,
  update,
  errors,
  offered,
  currency,
  productsFailed,
}: {
  values: LinesValues;
  /** Changes the values from what they are now. */
  update: (change: (values: LinesValues) => Partial<LinesValues>) => void;
  errors: FieldErrors;
  offered: readonly Offered[];
  currency: string;
  /** Whether the active Products could not be loaded. */
  productsFailed: boolean;
}): ReactElement {
  const priceOf = (productId: string): number | undefined =>
    offered.find((product) => product.id === productId)?.price;
  const amounts = values.lines.map((line) => {
    const price = priceOf(line.productId);
    const quantity = parseQuantity(line.quantity);
    return price === undefined || !quantity.ok ? undefined : lineAmount(price, quantity.text);
  });
  const discount = discountOf(values, currency);
  const sums = totals(
    amounts.filter((amount) => amount !== undefined),
    discount.ok ? discount.discount : null,
  );
  const money = (minor: bigint | number): string => formatPrice(Number(minor), currency);
  const setLine = (key: number, change: Partial<LineValues>): void => {
    update((v) => ({
      lines: v.lines.map((line) => (line.key === key ? { ...line, ...change } : line)),
    }));
  };

  return (
    <>
      <fieldset className="lines">
        <legend>Products *</legend>
        {productsFailed ? <ErrorMessage message="Could not load the Products." /> : null}
        {values.lines.map((line, index) => {
          const at = `line-${String(index)}`;
          const n = String(index + 1);
          const price = priceOf(line.productId);
          const amount = amounts[index];
          return (
            <div key={line.key} className="line">
              <Choice
                label={`Product ${n}`}
                value={line.productId}
                error={errors[`${at}-product`]}
                options={[
                  ["", "Choose a Product"],
                  ...offered.map((product): [string, string] => [
                    product.id,
                    product.retired
                      ? `${product.name} (retired, ${money(product.price)})`
                      : `${product.name} (${money(product.price)})`,
                  ]),
                ]}
                onChange={(productId) => {
                  setLine(line.key, { productId });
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
              <p className="muted">
                {price === undefined || amount === undefined
                  ? "–"
                  : `${money(price)} × ${line.quantity.trim()} = ${money(amount)}`}
              </p>
              <button
                type="button"
                className="secondary"
                aria-label={`Remove line ${n}`}
                onClick={() => {
                  update((v) => ({ lines: v.lines.filter((l) => l.key !== line.key) }));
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
            update((v) => ({ lines: [...v.lines, newLine()] }));
          }}
        >
          Add line
        </button>
      </fieldset>

      <Choice
        label="Discount"
        value={values.discountKind}
        options={[
          ["none", "None"],
          ["percent", "Percentage"],
          ["amount", "Amount"],
        ]}
        onChange={(kind) => {
          const chosen = DISCOUNT_KINDS.find((known) => known === kind) ?? "none";
          update(() => ({ discountKind: chosen, discountValue: "" }));
        }}
      />
      {values.discountKind === "none" ? null : (
        <Field
          label={values.discountKind === "percent" ? "Discount %" : "Discount amount"}
          name="discountValue"
          value={values.discountValue}
          error={errors["discount"]}
          onChange={(discountValue) => {
            update(() => ({ discountValue }));
          }}
        />
      )}

      <dl className="totals" role="group" aria-label="Total">
        <dt>Subtotal</dt>
        <dd>{money(sums.subtotal)}</dd>
        <dt>Discount</dt>
        <dd>−{money(sums.discountAmount)}</dd>
        <dt>Total</dt>
        <dd>{money(sums.total)}</dd>
      </dl>
    </>
  );
}

/** A labelled drop-down, with its error beside it. */
export function Choice({
  label,
  value,
  options,
  error,
  onChange,
}: {
  label: string;
  value: string;
  options: [value: string, label: string][];
  error?: string | undefined;
  onChange: (value: string) => void;
}): ReactElement {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map(([optionValue, optionLabel]) => (
          <option key={optionValue} value={optionValue}>
            {optionLabel}
          </option>
        ))}
      </select>
      {error === undefined ? null : (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

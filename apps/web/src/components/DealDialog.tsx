import {
  DEAL_TITLE_MAX_LENGTH,
  lineAmount,
  totals,
  type Deal,
  type DealCreate,
  type DealUpdate,
  type Discount,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { parsePercent, parseQuantity } from "../deals.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { formatPrice, parsePrice, priceInput } from "../money.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { Checkbox, Checkboxes, userName } from "./InteractionDialog.tsx";

/** A line as the form holds it: the Product chosen ("" for none yet) and the quantity typed. */
interface LineValues {
  /** Tells the rows apart while they are added and removed. */
  key: number;
  productId: string;
  quantity: string;
}

const DISCOUNT_KINDS = ["none", "percent", "amount"] as const satisfies readonly (
  "none" | Discount["kind"]
)[];
type DiscountKind = (typeof DISCOUNT_KINDS)[number];

interface Values {
  title: string;
  expectedCloseDate: string;
  /** "" until the Stages have loaded: then the first one. */
  stageId: string;
  /** The ticked Users, by id, with their names, in the order ticked. */
  users: ReadonlyMap<string, string>;
  lines: readonly LineValues[];
  discountKind: DiscountKind;
  /** A percentage, or an amount in the major unit ("12.50"), as typed. */
  discountValue: string;
}

/** A Product the form offers: an active one at its price, or one already on the Deal at its line's. */
interface Offered {
  id: string;
  name: string;
  price: number;
  retired: boolean;
}

let nextKey = 0;
const newLine = (productId = "", quantity = "1"): LineValues => ({
  key: nextKey++,
  productId,
  quantity,
});

function valuesOf(deal: Deal): Values {
  return {
    title: deal.title,
    expectedCloseDate: deal.expectedCloseDate,
    stageId: deal.stage?.id ?? "",
    users: new Map(deal.users.map((user) => [user.id, userName(user)])),
    lines: deal.lines.map((line) => newLine(line.product.id, String(line.quantity))),
    discountKind: deal.discount?.kind ?? "none",
    discountValue:
      deal.discount === null
        ? ""
        : deal.discount.kind === "percent"
          ? String(deal.discount.value)
          : priceInput(deal.discount.value, deal.currency),
  };
}

/** The Discount the form holds, or why it can't be one. */
function discountOf(
  values: Values,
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
 * The checks the browser can make before sending, keyed by field (`line-0-quantity` for a line's).
 * The API makes them too, and also checks that the Users and Products are still active.
 */
function check(values: Values, currency: string): FieldErrors {
  const errors: FieldErrors = {};
  if (values.title.trim() === "") errors["title"] = "Give the Deal a title.";
  else if (values.title.trim().length > DEAL_TITLE_MAX_LENGTH) {
    errors["title"] = `Use at most ${String(DEAL_TITLE_MAX_LENGTH)} characters.`;
  }
  if (values.expectedCloseDate === "") {
    errors["expectedCloseDate"] = "Choose the day it is expected to close.";
  }
  if (values.users.size === 0) errors["userIds"] = "Choose at least one User.";
  if (values.lines.length === 0) errors["lines"] = "Add at least one Product.";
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

/**
 * Opens a Deal at a Company, or edits an open one (`editing`). A new one starts in the first Stage,
 * for the signed-in User, with one line. When editing, everything is filled in as it is, Users
 * Deactivated and Products retired since included: they may stay. The subtotal, Discount and
 * total are worked out as the User types, the same way the API works them out.
 */
export function DealDialog({
  company,
  editing,
  onClose,
}: {
  company: { id: string; name: string };
  editing?: Deal;
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const me = useSignedInUser();
  const [values, setValues] = useState<Values>(() =>
    editing === undefined
      ? {
          title: "",
          expectedCloseDate: "",
          stageId: "",
          users: new Map([[me.id, me.displayName]]),
          lines: [newLine("", "1")],
          discountKind: "none",
          discountValue: "",
        }
      : valuesOf(editing),
  );
  const [errors, setErrors] = useState<FieldErrors>({});

  const users = useQuery({
    queryKey: ["users"],
    queryFn: ({ signal }) => api.listUsers({}, signal),
  });
  const stages = useQuery({
    queryKey: ["stages"],
    queryFn: ({ signal }) => api.listStages(signal),
  });
  const products = useQuery({
    queryKey: ["products", { includeRetired: false }],
    queryFn: ({ signal }) => api.listProducts({ includeRetired: false }, signal),
  });
  const currency = editing?.currency ?? products.data?.currency ?? "EUR";
  const stageId = values.stageId === "" ? (stages.data?.items[0]?.id ?? "") : values.stageId;

  // What is on the Deal keeps its line's price, retired or not; anything else at today's price.
  const offered: Offered[] = [
    ...(editing?.lines.map((line) => ({ ...line.product, price: line.price })) ?? []),
    ...(products.data?.items.filter(
      (product) => !(editing?.lines.some((line) => line.product.id === product.id) ?? false),
    ) ?? []),
  ];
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

  const save = useMutation({
    mutationFn: (change: { open: DealCreate } | { edit: DealUpdate; id: string }) =>
      "open" in change
        ? api.openDeal(company.id, change.open)
        : api.updateDeal(change.id, change.edit),
    onSuccess: async () => {
      // Opening one can change the Company's Relationships, and adds to its History.
      await Promise.all(
        ["deals", "history", "company"].map((key) =>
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
    const found = check(values, currency);
    setErrors(found);
    if (Object.keys(found).length > 0 || !discount.ok) return;
    const fields = {
      title: values.title.trim(),
      expectedCloseDate: values.expectedCloseDate,
      stageId,
      userIds: [...values.users.keys()],
      lines: values.lines.map((line) => {
        const quantity = parseQuantity(line.quantity);
        return { productId: line.productId, quantity: quantity.ok ? quantity.quantity : 0 };
      }),
      discount: discount.discount,
    };
    if (editing === undefined) save.mutate({ open: fields });
    else save.mutate({ id: editing.id, edit: { version: editing.version, ...fields } });
  }

  const set = (change: Partial<Values>): void => {
    setValues((v) => ({ ...v, ...change }));
  };
  const setLine = (key: number, change: Partial<LineValues>): void => {
    setValues((v) => ({
      ...v,
      lines: v.lines.map((line) => (line.key === key ? { ...line, ...change } : line)),
    }));
  };
  const toggleUser = (id: string, name: string): void => {
    setValues((v) => {
      const ticked = new Map(v.users);
      if (ticked.has(id)) ticked.delete(id);
      else ticked.set(id, name);
      return { ...v, users: ticked };
    });
  };

  const failure = save.isError ? toFailure(save.error) : undefined;
  const title = editing === undefined ? "Open deal" : "Edit Deal";
  const listedUserIds = new Set(users.data?.items.map((user) => user.id));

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
        <p>With {company.name}</p>
        <Field
          label="Title"
          name="title"
          required
          value={values.title}
          error={errors["title"]}
          onChange={(text) => {
            set({ title: text });
          }}
        />
        <Field
          label="Expected close date"
          name="expectedCloseDate"
          type="date"
          required
          value={values.expectedCloseDate}
          error={errors["expectedCloseDate"]}
          onChange={(expectedCloseDate) => {
            set({ expectedCloseDate });
          }}
        />
        <Choice
          label="Stage"
          value={stageId}
          error={errors["stageId"]}
          options={(stages.data?.items ?? []).map((stage) => [stage.id, stage.name])}
          onChange={(id) => {
            set({ stageId: id });
          }}
        />
        <Checkboxes legend="Users it is for *" error={errors["userIds"]}>
          {users.isError ? <ErrorMessage message="Could not load Users." /> : null}
          {/* Ticked, but not offered: such as a User who has lost access since. */}
          {users.isPending
            ? null
            : [...values.users]
                .filter(([id]) => !listedUserIds.has(id))
                .map(([id, name]) => (
                  <Checkbox
                    key={id}
                    label={name}
                    checked
                    onChange={() => {
                      toggleUser(id, name);
                    }}
                  />
                ))}
          {users.data?.items.map((user) => (
            <Checkbox
              key={user.id}
              label={user.displayName}
              checked={values.users.has(user.id)}
              onChange={() => {
                toggleUser(user.id, user.displayName);
              }}
            />
          ))}
        </Checkboxes>

        <fieldset className="lines">
          <legend>Products *</legend>
          {products.isError ? <ErrorMessage message="Could not load the Products." /> : null}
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
                    setValues((v) => ({ ...v, lines: v.lines.filter((l) => l.key !== line.key) }));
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
              setValues((v) => ({ ...v, lines: [...v.lines, newLine()] }));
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
            set({ discountKind: chosen, discountValue: "" });
          }}
        />
        {values.discountKind === "none" ? null : (
          <Field
            label={values.discountKind === "percent" ? "Discount %" : "Discount amount"}
            name="discountValue"
            value={values.discountValue}
            error={errors["discount"]}
            onChange={(discountValue) => {
              set({ discountValue });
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

        <ErrorMessage message={failure?.message} />
        <div className="actions">
          <button type="submit" disabled={save.isPending}>
            {editing === undefined ? "Open deal" : "Save"}
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A labelled drop-down, with its error beside it. */
function Choice({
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

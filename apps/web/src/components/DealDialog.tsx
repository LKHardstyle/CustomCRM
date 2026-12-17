import {
  DEAL_TITLE_MAX_LENGTH,
  type Deal,
  type DealCreate,
  type DealUpdate,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { Checkbox, Checkboxes, userName } from "./InteractionDialog.tsx";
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
  title: string;
  expectedCloseDate: string;
  /** "" until the Stages have loaded: then the first one. */
  stageId: string;
  /** The ticked Users, by id, with their names, in the order ticked. */
  users: ReadonlyMap<string, string>;
}

function valuesOf(deal: Deal): Values {
  return {
    title: deal.title,
    expectedCloseDate: deal.expectedCloseDate,
    stageId: deal.stage?.id ?? "",
    users: new Map(deal.users.map((user) => [user.id, userName(user)])),
    ...linesValuesOf(deal.lines, deal.discount, deal.currency),
  };
}

/**
 * The checks the browser can make before sending, keyed by field (`line-0-quantity` for a line's).
 * The API makes them too, and also checks that the Users and Products are still active.
 */
function check(values: Values, currency: string): FieldErrors {
  const errors: FieldErrors = checkLines(values, currency, "Add at least one Product.");
  if (values.title.trim() === "") errors["title"] = "Give the Deal a title.";
  else if (values.title.trim().length > DEAL_TITLE_MAX_LENGTH) {
    errors["title"] = `Use at most ${String(DEAL_TITLE_MAX_LENGTH)} characters.`;
  }
  if (values.expectedCloseDate === "") {
    errors["expectedCloseDate"] = "Choose the day it is expected to close.";
  }
  if (values.users.size === 0) errors["userIds"] = "Choose at least one User.";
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
          ...newLines(),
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
  const offered = offeredProducts(editing?.lines ?? [], products.data?.items);
  const discount = discountOf(values, currency);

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
      lines: linesToSend(values),
      discount: discount.discount,
    };
    if (editing === undefined) save.mutate({ open: fields });
    else save.mutate({ id: editing.id, edit: { version: editing.version, ...fields } });
  }

  const set = (change: Partial<Values>): void => {
    setValues((v) => ({ ...v, ...change }));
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

import {
  hasAdminPowersEverywhere,
  oneTimePeriodSchema,
  productCreateSchema,
  stageCreateSchema,
  supplyCreateSchema,
  type Product,
  type ProductUpdate,
  type Stage,
  type Supply,
  type SupplyUpdate,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { api } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { Field } from "../components/Field.tsx";
import { failureMessage, toFailure, type FormFailure } from "../forms.ts";
import { formatPrice, parsePrice, priceInput } from "../money.ts";
import { useSignedInUser } from "../signedInUser.ts";

const PRODUCTS = ["catalogue", "products"] as const;
const STAGES = ["catalogue", "stages"] as const;
const PERIOD = ["catalogue", "one-time-period"] as const;
const SUPPLIES = ["catalogue", "supplies"] as const;
/** How many Supplies the section lists at once; finding one narrows them down. */
const SUPPLIES_SHOWN = 100;

const NO_FAILURE: FormFailure = { fields: {}, message: undefined };

/** A section of the page, named by its heading. */
function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  const headingId = useId();
  return (
    <section className="card" aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * Admin settings: the Catalogue that Deals and Contracts draw on. Admins only: a Member is told so,
 * and nothing is asked of the API (it would refuse them every change anyway). `shownProduct` is a
 * Product a link pointed to, as a search result does: the Products include retired ones, and it is
 * scrolled into view and marked.
 */
export function AdminSettingsPage({
  shownProduct,
}: {
  shownProduct?: string | undefined;
}): ReactElement {
  const user = useSignedInUser();
  if (!hasAdminPowersEverywhere(user.role)) {
    return (
      <section>
        <h1>Admin settings</h1>
        <ErrorMessage message="Only an Admin can change these settings." />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }
  return (
    <section>
      <header className="page-header">
        <h1>Admin settings</h1>
      </header>
      <ProductsSection shown={shownProduct} />
      <StagesSection />
      <PeriodSection />
      <SuppliesSection />
    </section>
  );
}

// ---------- Products ----------

function ProductsSection({ shown }: { shown: string | undefined }): ReactElement {
  const queryClient = useQueryClient();
  const [includeRetired, setIncludeRetired] = useState(shown !== undefined);
  const products = useQuery({
    queryKey: [...PRODUCTS, { includeRetired }],
    queryFn: ({ signal }) => api.listProducts({ includeRetired }, signal),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: PRODUCTS });
  const currency = products.data?.currency;

  return (
    <Section title="Products">
      <label className="checkbox">
        <input
          type="checkbox"
          checked={includeRetired}
          onChange={(event) => {
            setIncludeRetired(event.target.checked);
          }}
        />{" "}
        Show retired
      </label>
      <ErrorMessage message={products.isError ? "Could not load the Products." : undefined} />
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="num">
              Price
            </th>
            <th scope="col">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {currency === undefined
            ? null
            : products.data?.items.map((product) => (
                <ProductRow
                  key={product.id}
                  product={product}
                  currency={currency}
                  onChanged={refresh}
                  shown={product.id === shown}
                />
              ))}
          {products.data?.items.length === 0 ? (
            <tr>
              <td colSpan={3}>No Products yet.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {currency === undefined ? null : <AddProductForm currency={currency} onAdded={refresh} />}
    </Section>
  );
}

function ProductRow({
  product,
  currency,
  onChanged,
  shown,
}: {
  product: Product;
  currency: string;
  onChanged: () => Promise<void>;
  /** A link pointed to it: it is scrolled into view and marked. */
  shown: boolean;
}): ReactElement {
  const row = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (shown) row.current?.scrollIntoView({ block: "center" });
  }, [shown]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(product.name);
  const [price, setPrice] = useState(priceInput(product.price, currency));
  const [failure, setFailure] = useState(NO_FAILURE);
  const update = useMutation({
    mutationFn: (body: ProductUpdate) => api.updateProduct(product.id, body),
    onSuccess: async () => {
      setEditing(false);
      await onChanged();
    },
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });

  if (!editing) {
    return (
      <tr ref={row} aria-current={shown ? "true" : undefined}>
        <td>{product.name}</td>
        <td className="num">{formatPrice(product.price, currency)}</td>
        <td className="actions">
          {product.retired ? (
            <span className="muted">Retired</span>
          ) : (
            <>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setName(product.name);
                  setPrice(priceInput(product.price, currency));
                  setFailure(NO_FAILURE);
                  setEditing(true);
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="secondary"
                disabled={update.isPending}
                onClick={() => {
                  update.mutate({ version: product.version, retired: true });
                }}
              >
                Retire
              </button>
            </>
          )}
          <ErrorMessage message={failureMessage(update.error)} />
        </td>
      </tr>
    );
  }

  const save = (): void => {
    const parsedName = productCreateSchema.shape.name.safeParse(name);
    const parsedPrice = parsePrice(price, currency);
    if (!parsedName.success || !parsedPrice.ok) {
      setFailure({
        fields: {
          ...(parsedName.success ? {} : { name: parsedName.error.issues[0]?.message }),
          ...(parsedPrice.ok ? {} : { price: parsedPrice.message }),
        },
        message: undefined,
      });
      return;
    }
    update.mutate({
      version: product.version,
      ...(parsedName.data === product.name ? {} : { name: parsedName.data }),
      ...(parsedPrice.minor === product.price ? {} : { price: parsedPrice.minor }),
    });
  };

  return (
    <tr>
      <td>
        <Field
          label={`Name of ${product.name}`}
          name="name"
          value={name}
          onChange={setName}
          error={failure.fields["name"]}
        />
      </td>
      <td>
        <Field
          label={`Price of ${product.name} (${currency})`}
          name="price"
          value={price}
          onChange={setPrice}
          error={failure.fields["price"]}
        />
      </td>
      <td className="actions">
        <button type="button" disabled={update.isPending} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setEditing(false);
          }}
        >
          Cancel
        </button>
        <ErrorMessage message={failure.message} />
      </td>
    </tr>
  );
}

function AddProductForm({
  currency,
  onAdded,
}: {
  currency: string;
  onAdded: () => Promise<void>;
}): ReactElement {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [failure, setFailure] = useState(NO_FAILURE);
  const add = useMutation({
    mutationFn: api.addProduct,
    onSuccess: async () => {
      setName("");
      setPrice("");
      await onAdded();
    },
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const parsedName = productCreateSchema.shape.name.safeParse(name);
        const parsedPrice = parsePrice(price, currency);
        if (!parsedName.success || !parsedPrice.ok) {
          setFailure({
            fields: {
              ...(parsedName.success ? {} : { name: "Enter a name" }),
              ...(parsedPrice.ok ? {} : { price: parsedPrice.message }),
            },
            message: undefined,
          });
          return;
        }
        setFailure(NO_FAILURE);
        add.mutate({ name: parsedName.data, price: parsedPrice.minor });
      }}
    >
      <h3>Add a Product</h3>
      <div className="grid">
        <Field
          label="Name"
          name="name"
          value={name}
          onChange={setName}
          error={failure.fields["name"]}
          required
        />
        <Field
          label={`Price (${currency})`}
          name="price"
          value={price}
          onChange={setPrice}
          error={failure.fields["price"]}
          required
        />
      </div>
      <ErrorMessage message={failure.message} />
      <div className="actions">
        <button type="submit" disabled={add.isPending}>
          Add product
        </button>
      </div>
    </form>
  );
}

// ---------- Stages ----------

function StagesSection(): ReactElement {
  const queryClient = useQueryClient();
  const stages = useQuery({ queryKey: STAGES, queryFn: ({ signal }) => api.listStages(signal) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: STAGES });
  const [actionError, setActionError] = useState<unknown>(null);
  const update = useMutation({
    mutationFn: ({ stage, position }: { stage: Stage; position: number }) =>
      api.updateStage(stage.id, { version: stage.version, position }),
    onSuccess: refresh,
    onError: setActionError,
  });
  const remove = useMutation({
    mutationFn: (stage: Stage) => api.removeStage(stage.id),
    onSuccess: refresh,
    onError: setActionError,
  });
  const items = stages.data?.items ?? [];

  return (
    <Section title="Stages">
      <p className="muted">
        The open steps of the pipeline, in order. Won and Lost are how a Deal ends, not Stages.
      </p>
      <ErrorMessage message={stages.isError ? "Could not load the Stages." : undefined} />
      <ErrorMessage message={failureMessage(actionError)} />
      <ol>
        {items.map((stage) => (
          <StageItem
            key={stage.id}
            stage={stage}
            last={stage.position === items.length}
            only={items.length === 1}
            busy={update.isPending || remove.isPending}
            onMove={(position) => {
              setActionError(null);
              update.mutate({ stage, position });
            }}
            onRemove={() => {
              setActionError(null);
              remove.mutate(stage);
            }}
            onRenamed={refresh}
          />
        ))}
      </ol>
      <AddStageForm onAdded={refresh} />
    </Section>
  );
}

function StageItem({
  stage,
  last,
  only,
  busy,
  onMove,
  onRemove,
  onRenamed,
}: {
  stage: Stage;
  last: boolean;
  only: boolean;
  busy: boolean;
  onMove: (position: number) => void;
  onRemove: () => void;
  onRenamed: () => Promise<void>;
}): ReactElement {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(stage.name);
  const [failure, setFailure] = useState(NO_FAILURE);
  const rename = useMutation({
    mutationFn: (newName: string) =>
      api.updateStage(stage.id, { version: stage.version, name: newName }),
    onSuccess: async () => {
      setRenaming(false);
      await onRenamed();
    },
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });

  if (renaming) {
    return (
      <li>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = stageCreateSchema.shape.name.safeParse(name);
            if (!parsed.success) {
              setFailure({ fields: { name: "Enter a name" }, message: undefined });
              return;
            }
            rename.mutate(parsed.data);
          }}
        >
          <Field
            label={`Name of ${stage.name}`}
            name="name"
            value={name}
            onChange={setName}
            error={failure.fields["name"]}
          />
          <ErrorMessage message={failure.message} />
          <div className="actions">
            <button type="submit" disabled={rename.isPending}>
              Save
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setRenaming(false);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li>
      <span>{stage.name}</span>{" "}
      <span className="actions">
        <button
          type="button"
          className="secondary"
          aria-label={`Move ${stage.name} up`}
          disabled={busy || stage.position === 1}
          onClick={() => {
            onMove(stage.position - 1);
          }}
        >
          ↑
        </button>
        <button
          type="button"
          className="secondary"
          aria-label={`Move ${stage.name} down`}
          disabled={busy || last}
          onClick={() => {
            onMove(stage.position + 1);
          }}
        >
          ↓
        </button>
        <button
          type="button"
          className="secondary"
          aria-label={`Rename ${stage.name}`}
          onClick={() => {
            setName(stage.name);
            setFailure(NO_FAILURE);
            setRenaming(true);
          }}
        >
          Rename
        </button>
        {/* There is always at least one Stage. */}
        {only ? null : (
          <button
            type="button"
            className="danger"
            aria-label={`Remove ${stage.name}`}
            disabled={busy}
            onClick={onRemove}
          >
            Remove
          </button>
        )}
      </span>
    </li>
  );
}

function AddStageForm({ onAdded }: { onAdded: () => Promise<void> }): ReactElement {
  const [name, setName] = useState("");
  const [failure, setFailure] = useState(NO_FAILURE);
  const add = useMutation({
    mutationFn: api.addStage,
    onSuccess: async () => {
      setName("");
      await onAdded();
    },
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = stageCreateSchema.safeParse({ name });
        if (!parsed.success) {
          setFailure({ fields: { name: "Enter a name" }, message: undefined });
          return;
        }
        setFailure(NO_FAILURE);
        add.mutate(parsed.data);
      }}
    >
      <Field
        label="New Stage"
        name="name"
        value={name}
        onChange={setName}
        error={failure.fields["name"]}
      />
      <ErrorMessage message={failure.message} />
      <div className="actions">
        <button type="submit" disabled={add.isPending}>
          Add stage
        </button>
      </div>
    </form>
  );
}

// ---------- The one-time period ----------

function PeriodSection(): ReactElement {
  const period = useQuery({
    queryKey: PERIOD,
    queryFn: ({ signal }) => api.oneTimePeriod(signal),
  });
  return (
    <Section title="One-time Contracts">
      <p className="muted">
        How long a one-time Contract counts as running after it starts. Changing it moves no
        existing Contract.
      </p>
      <ErrorMessage message={period.isError ? "Could not load the period." : undefined} />
      {period.data === undefined ? null : <PeriodForm months={period.data.months} />}
    </Section>
  );
}

function PeriodForm({ months: loaded }: { months: number }): ReactElement {
  const queryClient = useQueryClient();
  const [months, setMonths] = useState(String(loaded));
  const [failure, setFailure] = useState(NO_FAILURE);
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: api.setOneTimePeriod,
    onSuccess: async (period) => {
      queryClient.setQueryData(PERIOD, period);
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: PERIOD });
    },
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setSaved(false);
        const parsed = /^\d+$/.test(months.trim())
          ? oneTimePeriodSchema.safeParse({ months: Number(months) })
          : undefined;
        if (parsed?.success !== true) {
          setFailure({
            fields: { months: "Enter whole months from 1 to 120" },
            message: undefined,
          });
          return;
        }
        setFailure(NO_FAILURE);
        save.mutate(parsed.data);
      }}
    >
      <Field
        label="One-time period (months)"
        name="months"
        value={months}
        onChange={setMonths}
        error={failure.fields["months"]}
      />
      <ErrorMessage message={failure.message} />
      <div className="actions">
        <button type="submit" disabled={save.isPending}>
          Save period
        </button>
        {saved ? <span role="status">Saved.</span> : null}
      </div>
    </form>
  );
}

// ---------- Supplies ----------

/**
 * Supplies, found by any name: Admins rename them, change their unit, remove their other names,
 * and merge another Supply into one. Owners add Supplies and names from the Supply picker.
 */
function SuppliesSection(): ReactElement {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const supplies = useQuery({
    queryKey: [...SUPPLIES, { search }],
    queryFn: ({ signal }) => api.listSupplies({ search, limit: SUPPLIES_SHOWN }, signal),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: SUPPLIES });
  const items = supplies.data?.items ?? [];

  return (
    <Section title="Supplies">
      <Field label="Find a Supply" name="search" value={search} onChange={setSearch} />
      <ErrorMessage message={supplies.isError ? "Could not load the Supplies." : undefined} />
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Other names</th>
            <th scope="col">Unit</th>
            <th scope="col">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((supply) => (
            <SupplyRow
              key={supply.id}
              supply={supply}
              others={items.filter((other) => other.id !== supply.id)}
              onChanged={refresh}
            />
          ))}
          {supplies.data?.items.length === 0 ? (
            <tr>
              <td colSpan={4}>{search === "" ? "No Supplies yet." : "No Supply has that name."}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {supplies.data !== undefined && supplies.data.total > items.length ? (
        <p className="muted">
          Showing {items.length} of {supplies.data.total}. Find a Supply to see the others.
        </p>
      ) : null}
    </Section>
  );
}

/** One Supply, with its names and unit, edited or merged in place. */
function SupplyRow({
  supply,
  others,
  onChanged,
}: {
  supply: Supply;
  /** The other Supplies listed, which may be merged into this one. */
  others: Supply[];
  onChanged: () => Promise<void>;
}): ReactElement {
  const [mode, setMode] = useState<"view" | "edit" | "merge">("view");
  const update = useMutation({
    mutationFn: (body: SupplyUpdate) => api.updateSupply(supply.id, body),
    onSuccess: async () => {
      setMode("view");
      await onChanged();
    },
  });

  if (mode === "edit") {
    return (
      <EditSupplyRow
        supply={supply}
        onDone={async (changed) => {
          setMode("view");
          if (changed) await onChanged();
        }}
      />
    );
  }

  return (
    <>
      <tr>
        <td>
          <Link to="/supplies/$supplyId" params={{ supplyId: supply.id }}>
            {supply.name}
          </Link>
        </td>
        <td>
          <ul className="names">
            {supply.otherNames.map((name) => (
              <li key={name}>
                {name}{" "}
                <button
                  type="button"
                  className="secondary"
                  aria-label={`Remove ${name} from ${supply.name}`}
                  disabled={update.isPending}
                  onClick={() => {
                    update.mutate({ version: supply.version, removeNames: [name] });
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </td>
        <td>{supply.unit}</td>
        <td className="actions">
          <button
            type="button"
            className="secondary"
            aria-label={`Edit ${supply.name}`}
            onClick={() => {
              setMode("edit");
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="secondary"
            aria-label={`Merge another into ${supply.name}`}
            onClick={() => {
              setMode(mode === "merge" ? "view" : "merge");
            }}
          >
            Merge into this
          </button>
          <ErrorMessage message={failureMessage(update.error)} />
        </td>
      </tr>
      {mode === "merge" ? (
        <tr>
          <td colSpan={4}>
            <MergeSupplyForm
              supply={supply}
              others={others}
              onDone={async (merged) => {
                setMode("view");
                if (merged) await onChanged();
              }}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Renames a Supply and changes its unit, sending only what changed. */
function EditSupplyRow({
  supply,
  onDone,
}: {
  supply: Supply;
  /** `changed`: whether anything was saved. */
  onDone: (changed: boolean) => Promise<void>;
}): ReactElement {
  const [name, setName] = useState(supply.name);
  const [unit, setUnit] = useState(supply.unit);
  const [failure, setFailure] = useState(NO_FAILURE);
  const update = useMutation({
    mutationFn: (body: SupplyUpdate) => api.updateSupply(supply.id, body),
    onSuccess: () => onDone(true),
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });

  const save = (): void => {
    const parsedName = supplyCreateSchema.shape.name.safeParse(name);
    const parsedUnit = supplyCreateSchema.shape.unit.safeParse(unit);
    if (!parsedName.success || !parsedUnit.success) {
      setFailure({
        fields: {
          ...(parsedName.success ? {} : { name: "Enter a name" }),
          ...(parsedUnit.success ? {} : { unit: "Enter a unit" }),
        },
        message: undefined,
      });
      return;
    }
    const changes = {
      ...(parsedName.data === supply.name ? {} : { name: parsedName.data }),
      ...(parsedUnit.data === supply.unit ? {} : { unit: parsedUnit.data }),
    };
    if (Object.keys(changes).length === 0) {
      void onDone(false);
      return;
    }
    update.mutate({ version: supply.version, ...changes });
  };

  return (
    <tr>
      <td>
        <Field
          label={`Name of ${supply.name}`}
          name="name"
          value={name}
          onChange={setName}
          error={failure.fields["name"]}
        />
      </td>
      <td>{supply.otherNames.join(", ")}</td>
      <td>
        <Field
          label={`Unit of ${supply.name}`}
          name="unit"
          value={unit}
          onChange={setUnit}
          error={failure.fields["unit"]}
        />
      </td>
      <td className="actions">
        <button type="button" disabled={update.isPending} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            void onDone(false);
          }}
        >
          Cancel
        </button>
        <ErrorMessage message={failure.message} />
      </td>
    </tr>
  );
}

/**
 * Merges one of the other listed Supplies into this one: its Contract lines and names move here,
 * and it is gone.
 */
function MergeSupplyForm({
  supply,
  others,
  onDone,
}: {
  supply: Supply;
  others: Supply[];
  /** `merged`: whether the merge was made. */
  onDone: (merged: boolean) => Promise<void>;
}): ReactElement {
  const selectId = useId();
  const [chosen, setChosen] = useState("");
  const [failure, setFailure] = useState(NO_FAILURE);
  const merge = useMutation({
    mutationFn: (supplyId: string) =>
      api.mergeSupply(supply.id, { version: supply.version, supplyId }),
    onSuccess: () => onDone(true),
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });

  return (
    <form
      noValidate
      aria-label={`Merge into ${supply.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen === "") {
          setFailure({ fields: { supplyId: "Choose a Supply" }, message: undefined });
          return;
        }
        setFailure(NO_FAILURE);
        merge.mutate(chosen);
      }}
    >
      <p>
        Every Contract line and every name of the Supply you choose moves to {supply.name}, and the
        other Supply is gone. Both have to be counted in the same unit.
      </p>
      <div className="field">
        <label htmlFor={selectId}>Supply to merge</label>
        <select
          id={selectId}
          value={chosen}
          aria-invalid={failure.fields["supplyId"] === undefined ? undefined : true}
          onChange={(event) => {
            setChosen(event.target.value);
          }}
        >
          <option value="">Choose a Supply</option>
          {others.map((other) => (
            <option key={other.id} value={other.id}>
              {other.name}
            </option>
          ))}
        </select>
        <ErrorMessage message={failure.fields["supplyId"]} />
      </div>
      <ErrorMessage message={failure.message} />
      <div className="actions">
        <button type="submit" disabled={merge.isPending}>
          Merge
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            void onDone(false);
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

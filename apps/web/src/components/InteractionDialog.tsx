import {
  SUMMARY_MAX_LENGTH,
  interactionDirectionSchema,
  interactionKindSchema,
  interactionOutcomeSchema,
  type Interaction,
  type InteractionCreate,
  type InteractionUpdate,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactElement, type ReactNode } from "react";
import { api } from "../api.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { DIRECTION_LABELS, KIND_LABELS, OUTCOME_LABELS } from "../interactions.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { useDebounced } from "../useDebounced.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import { TextAreaField } from "./TextAreaField.tsx";

/** A Contact person, as far as the dialog needs to name them. */
export interface ContactPersonName {
  id: string;
  firstName: string;
  lastName: string;
}

export const fullName = (cp: ContactPersonName): string => `${cp.firstName} ${cp.lastName}`;

/** A moment as a datetime-local field shows it: the viewer's local time, to the minute. */
function localMinute(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

interface Values {
  kind: InteractionCreate["kind"];
  direction: InteractionCreate["direction"];
  outcome: InteractionCreate["outcome"];
  /** Local time, as the datetime-local field holds it. */
  when: string;
  /** The ticked Contact persons, by id, with their names, in the order ticked. */
  contactPersons: ReadonlyMap<string, string>;
  /** The ticked Users, by id, with their names, in the order ticked. */
  users: ReadonlyMap<string, string>;
  summary: string;
}

/**
 * The checks the browser can make before sending. The API makes them too, and also checks that
 * everyone chosen is still active.
 */
function check(values: Values, now: Date): FieldErrors {
  const errors: FieldErrors = {};
  if (values.contactPersons.size === 0) {
    errors["contactPersonIds"] = "Choose at least one Contact person.";
  }
  if (values.users.size === 0) errors["userIds"] = "Choose at least one User.";
  const at = new Date(values.when);
  if (values.when === "" || Number.isNaN(at.getTime())) {
    errors["happenedAt"] = "Enter when it happened.";
  } else if (at.getTime() > now.getTime()) {
    errors["happenedAt"] = "It can't be in the future.";
  }
  return errors;
}

/** How the dialog names a User who took part, marked if they have lost access since. */
export const userName = (user: { displayName: string; deactivated: boolean }): string =>
  user.deactivated ? `${user.displayName} (no longer has access)` : user.displayName;

/** The values of an Interaction as the form holds them. */
function valuesOf(interaction: Interaction): Values {
  return {
    kind: interaction.kind,
    direction: interaction.direction,
    outcome: interaction.outcome,
    when: localMinute(new Date(interaction.happenedAt)),
    contactPersons: new Map(
      interaction.contactPersons.map((cp) => [
        cp.id,
        `${fullName(cp)}${cp.archived ? " (archived)" : ""}`,
      ]),
    ),
    users: new Map(interaction.users.map((user) => [user.id, userName(user)])),
    summary: interaction.summary ?? "",
  };
}

/**
 * Logs an Interaction with a Company, or edits one (`editing`). When logging, the signed-in User
 * is ticked as taking part, and so are `contactPersons` (the Contact person whose page it was
 * opened from). When editing, everything is filled in as it is, people archived or Deactivated
 * since included: they may stay. The Company never changes. `onLogged` hears of a new one.
 */
export function InteractionDialog({
  company,
  onClose,
  onLogged,
  ...mode
}: {
  company: { id: string; name: string | undefined };
  onClose: () => void;
  onLogged?: (interaction: Interaction) => void;
} & ({ contactPersons: readonly ContactPersonName[] } | { editing: Interaction })): ReactElement {
  const queryClient = useQueryClient();
  const me = useSignedInUser();
  const editing = "editing" in mode ? mode.editing : undefined;
  const [values, setValues] = useState<Values>(() =>
    editing === undefined
      ? {
          kind: "call",
          direction: "outgoing",
          outcome: "reached",
          when: localMinute(new Date()),
          contactPersons: new Map(
            "contactPersons" in mode ? mode.contactPersons.map((cp) => [cp.id, fullName(cp)]) : [],
          ),
          users: new Map([[me.id, me.displayName]]),
          summary: "",
        }
      : valuesOf(editing),
  );
  // What the When field held when the dialog opened: if untouched, the moment is kept exactly.
  const [initialWhen] = useState(values.when);
  const [errors, setErrors] = useState<FieldErrors>({});

  const users = useQuery({
    queryKey: ["users"],
    queryFn: ({ signal }) => api.listUsers({}, signal),
  });

  const save = useMutation({
    mutationFn: (change: { log: InteractionCreate } | { edit: InteractionUpdate; id: string }) =>
      "log" in change
        ? api.logInteraction(company.id, change.log)
        : api.updateInteraction(change.id, change.edit),
    onSuccess: async (saved, change) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["interactions"] }),
        queryClient.invalidateQueries({ queryKey: ["history", "interaction"] }),
      ]);
      if ("log" in change) onLogged?.(saved);
      onClose();
    },
    onError: (error) => {
      setErrors(toFailure(error).fields);
    },
  });

  function submit(): void {
    const found = check(values, new Date());
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const summary = values.summary.trim();
    const facts = {
      contactPersonIds: [...values.contactPersons.keys()],
      userIds: [...values.users.keys()],
      kind: values.kind,
      direction: values.direction,
      outcome: values.outcome,
    };
    if (editing === undefined) {
      save.mutate({
        log: {
          ...facts,
          happenedAt: new Date(values.when).toISOString(),
          ...(summary === "" ? {} : { summary }),
        },
      });
    } else {
      save.mutate({
        id: editing.id,
        edit: {
          version: editing.version,
          ...facts,
          happenedAt:
            values.when === initialWhen ? editing.happenedAt : new Date(values.when).toISOString(),
          // Blank clears it.
          summary,
        },
      });
    }
  }

  const toggleUser = (id: string, name: string): void => {
    setValues((v) => {
      const ticked = new Map(v.users);
      if (ticked.has(id)) ticked.delete(id);
      else ticked.set(id, name);
      return { ...v, users: ticked };
    });
  };
  const toggleContactPerson = (id: string, name: string): void => {
    setValues((v) => {
      const ticked = new Map(v.contactPersons);
      if (ticked.has(id)) ticked.delete(id);
      else ticked.set(id, name);
      return { ...v, contactPersons: ticked };
    });
  };
  const failure = save.isError ? toFailure(save.error) : undefined;
  const title = editing === undefined ? "Log Interaction" : "Edit Interaction";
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
        <p>With {company.name ?? "…"}</p>
        <div className="grid">
          <Select
            label="Kind"
            value={values.kind}
            options={interactionKindSchema.options.map((kind) => [kind, KIND_LABELS[kind]])}
            onChange={(kind) => {
              setValues((v) => ({ ...v, kind: interactionKindSchema.parse(kind) }));
            }}
          />
          <Select
            label="Direction"
            value={values.direction}
            options={interactionDirectionSchema.options.map((d) => [d, DIRECTION_LABELS[d]])}
            onChange={(direction) => {
              setValues((v) => ({ ...v, direction: interactionDirectionSchema.parse(direction) }));
            }}
          />
          <Select
            label="Outcome"
            value={values.outcome}
            options={interactionOutcomeSchema.options.map((o) => [o, OUTCOME_LABELS[o]])}
            onChange={(outcome) => {
              setValues((v) => ({ ...v, outcome: interactionOutcomeSchema.parse(outcome) }));
            }}
          />
          <Field
            label="When"
            name="happenedAt"
            type="datetime-local"
            required
            max={localMinute(new Date())}
            value={values.when}
            error={errors["happenedAt"]}
            onChange={(when) => {
              setValues((v) => ({ ...v, when }));
            }}
          />
        </div>
        <ContactPersonChoice
          companyId={company.id}
          ticked={values.contactPersons}
          onToggle={toggleContactPerson}
          error={errors["contactPersonIds"]}
        />
        <Checkboxes legend="Users who took part *" error={errors["userIds"]}>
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
        <TextAreaField
          label="Summary (optional)"
          name="summary"
          maxLength={SUMMARY_MAX_LENGTH}
          value={values.summary}
          error={errors["summary"]}
          onChange={(summary) => {
            setValues((v) => ({ ...v, summary }));
          }}
        />
        <ErrorMessage message={failure?.message} />
        <div className="actions">
          <button type="submit" disabled={save.isPending}>
            {editing === undefined ? "Log Interaction" : "Save"}
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** How many of a Company's Contact persons the dialog lists at once; the API allows up to 100. */
const CONTACT_PERSONS_LISTED = 100;

/**
 * The Contact persons of the Company to tick, searchable, so any of them can be found however
 * many there are. Those ticked stay listed, ticked, whatever the search finds.
 */
export function ContactPersonChoice({
  companyId,
  ticked,
  onToggle,
  error,
  legend = "Contact persons *",
}: {
  companyId: string;
  ticked: ReadonlyMap<string, string>;
  onToggle: (id: string, name: string) => void;
  error: string | undefined;
  legend?: string;
}): ReactElement {
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim());
  const found = useQuery({
    queryKey: ["contact-persons", companyId, { search: debounced, picker: true }],
    queryFn: ({ signal }) =>
      api.listContactPersons(
        companyId,
        { search: debounced, limit: CONTACT_PERSONS_LISTED },
        signal,
      ),
  });
  const items = found.data?.items ?? [];
  const foundIds = new Set(items.map((cp) => cp.id));
  const tickedNotFound = [...ticked].filter(([id]) => !foundIds.has(id));

  return (
    <Checkboxes legend={legend} error={error}>
      <input
        type="search"
        aria-label="Find a Contact person"
        placeholder="Find a Contact person"
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
        }}
      />
      {found.isError ? <ErrorMessage message="Could not load Contact persons." /> : null}
      {tickedNotFound.map(([id, name]) => (
        <Checkbox
          key={id}
          label={name}
          checked
          onChange={() => {
            onToggle(id, name);
          }}
        />
      ))}
      {items.map((cp) => (
        <Checkbox
          key={cp.id}
          label={fullName(cp)}
          checked={ticked.has(cp.id)}
          onChange={() => {
            onToggle(cp.id, fullName(cp));
          }}
        />
      ))}
      {found.data !== undefined && found.data.total > items.length ? (
        <p className="muted">
          Showing {items.length} of {found.data.total}. Search to find the others.
        </p>
      ) : null}
    </Checkboxes>
  );
}

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [value: string, label: string][];
  onChange: (value: string) => void;
}): ReactElement {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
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
    </div>
  );
}

export function Checkboxes({
  legend,
  error,
  children,
}: {
  legend: string;
  error: string | undefined;
  children: ReactNode;
}): ReactElement {
  const errorId = useId();
  return (
    <fieldset className="checkboxes" aria-describedby={error === undefined ? undefined : errorId}>
      <legend>{legend}</legend>
      {children}
      {error === undefined ? null : (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </fieldset>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}): ReactElement {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={onChange} /> {label}
    </label>
  );
}

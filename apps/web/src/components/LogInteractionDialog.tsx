import {
  SUMMARY_MAX_LENGTH,
  interactionDirectionSchema,
  interactionKindSchema,
  interactionOutcomeSchema,
  type InteractionCreate,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactElement, type ReactNode } from "react";
import { api } from "../api.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { DIRECTION_LABELS, KIND_LABELS, OUTCOME_LABELS } from "../interactions.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";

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
  contactPersonIds: ReadonlySet<string>;
  userIds: ReadonlySet<string>;
  summary: string;
}

/**
 * Every ticked id: those listed in the order they are listed, then any that aren't (such as the
 * Contact person the dialog was opened for, when not among the first ones listed).
 */
function inListedOrder(
  ticked: ReadonlySet<string>,
  listed: readonly { id: string }[] | undefined,
): string[] {
  const ids = (listed ?? []).map((item) => item.id);
  const shown = new Set(ids);
  return [...ids.filter((id) => ticked.has(id)), ...[...ticked].filter((id) => !shown.has(id))];
}

/**
 * The checks the browser can make before sending. The API makes them too, and also checks that
 * everyone chosen is still active.
 */
function check(values: Values, now: Date): FieldErrors {
  const errors: FieldErrors = {};
  if (values.contactPersonIds.size === 0) {
    errors["contactPersonIds"] = "Choose at least one Contact person.";
  }
  if (values.userIds.size === 0) errors["userIds"] = "Choose at least one User.";
  const at = new Date(values.when);
  if (values.when === "" || Number.isNaN(at.getTime())) {
    errors["happenedAt"] = "Enter when it happened.";
  } else if (at.getTime() > now.getTime()) {
    errors["happenedAt"] = "It can't be in the future.";
  }
  return errors;
}

/**
 * Logs an Interaction with a Company. The signed-in User is ticked as taking part, and so are
 * `contactPersonIds` (the Contact person whose page it was opened from).
 */
export function LogInteractionDialog({
  company,
  contactPersonIds,
  onClose,
}: {
  company: { id: string; name: string | undefined };
  contactPersonIds: readonly string[];
  onClose: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const me = useSignedInUser();
  const [values, setValues] = useState<Values>(() => ({
    kind: "call",
    direction: "outgoing",
    outcome: "reached",
    when: localMinute(new Date()),
    contactPersonIds: new Set(contactPersonIds),
    userIds: new Set([me.id]),
    summary: "",
  }));
  const [errors, setErrors] = useState<FieldErrors>({});

  const contactPersons = useQuery({
    queryKey: ["contact-persons", company.id],
    queryFn: ({ signal }) => api.listContactPersons(company.id, { limit: 100 }, signal),
  });
  const users = useQuery({
    queryKey: ["users"],
    queryFn: ({ signal }) => api.listUsers(signal),
  });

  const log = useMutation({
    mutationFn: (body: InteractionCreate) => api.logInteraction(company.id, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["interactions"] });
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
    log.mutate({
      contactPersonIds: inListedOrder(values.contactPersonIds, contactPersons.data?.items),
      userIds: inListedOrder(values.userIds, users.data?.items),
      kind: values.kind,
      direction: values.direction,
      outcome: values.outcome,
      happenedAt: new Date(values.when).toISOString(),
      ...(summary === "" ? {} : { summary }),
    });
  }

  const toggle = (key: "contactPersonIds" | "userIds", id: string): void => {
    setValues((v) => {
      const ids = new Set(v[key]);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { ...v, [key]: ids };
    });
  };
  const failure = log.isError ? toFailure(log.error) : undefined;

  return (
    <Dialog title="Log Interaction">
      <form
        noValidate
        aria-label="Log Interaction"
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
        <Checkboxes legend="Contact persons *" error={errors["contactPersonIds"]}>
          {contactPersons.isError ? (
            <ErrorMessage message="Could not load Contact persons." />
          ) : null}
          {contactPersons.data?.items.map((cp) => (
            <Checkbox
              key={cp.id}
              label={`${cp.firstName} ${cp.lastName}`}
              checked={values.contactPersonIds.has(cp.id)}
              onChange={() => {
                toggle("contactPersonIds", cp.id);
              }}
            />
          ))}
        </Checkboxes>
        <Checkboxes legend="Users who took part *" error={errors["userIds"]}>
          {users.isError ? <ErrorMessage message="Could not load Users." /> : null}
          {users.data?.items.map((user) => (
            <Checkbox
              key={user.id}
              label={user.displayName}
              checked={values.userIds.has(user.id)}
              onChange={() => {
                toggle("userIds", user.id);
              }}
            />
          ))}
        </Checkboxes>
        <SummaryField
          value={values.summary}
          error={errors["summary"]}
          onChange={(summary) => {
            setValues((v) => ({ ...v, summary }));
          }}
        />
        <ErrorMessage message={failure?.message} />
        <div className="actions">
          <button type="submit" disabled={log.isPending}>
            Log Interaction
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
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

function Checkboxes({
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

function Checkbox({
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

function SummaryField({
  value,
  error,
  onChange,
}: {
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}): ReactElement {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>Summary (optional)</label>
      <textarea
        id={id}
        name="summary"
        rows={4}
        maxLength={SUMMARY_MAX_LENGTH}
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {error === undefined ? null : (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

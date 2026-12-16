import {
  DESCRIPTION_MAX_LENGTH,
  type FollowUp,
  type FollowUpCreate,
  type FollowUpUpdate,
  type Interaction,
} from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { localDate } from "../follow-ups.ts";
import { toFailure, type FieldErrors } from "../forms.ts";
import { formatMoment, KIND_LABELS } from "../interactions.ts";
import { useSignedInUser } from "../signedInUser.ts";
import { Dialog } from "./Dialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { Field } from "./Field.tsx";
import {
  Checkbox,
  Checkboxes,
  ContactPersonChoice,
  fullName,
  userName,
  type ContactPersonName,
} from "./InteractionDialog.tsx";
import { TextAreaField } from "./TextAreaField.tsx";

interface Values {
  description: string;
  dueDate: string;
  /** The ticked Contact persons, by id, with their names, in the order ticked. */
  contactPersons: ReadonlyMap<string, string>;
  /** The ticked Users, by id, with their names, in the order ticked. */
  users: ReadonlyMap<string, string>;
  /** The Interaction it came after, or null. */
  interaction: FollowUp["interaction"];
}

/** What a Follow-up is planned from: nothing, a Contact person's page, or an Interaction. */
export type PlanFrom =
  { contactPersons: readonly ContactPersonName[] } | { interaction: Interaction };

/**
 * The checks the browser can make before sending. The API makes them too, and also checks that
 * everyone chosen is still active and that the due date is still today somewhere.
 */
function check(values: Values, initialDueDate: string | undefined, today: string): FieldErrors {
  const errors: FieldErrors = {};
  if (values.description.trim() === "") errors["description"] = "Say what to do.";
  if (values.users.size === 0) errors["userIds"] = "Choose at least one User.";
  if (values.dueDate === "") errors["dueDate"] = "Choose the day it is due.";
  else if (values.dueDate < today && values.dueDate !== initialDueDate) {
    errors["dueDate"] = "Choose today or a later day.";
  }
  return errors;
}

function valuesOf(followUp: FollowUp): Values {
  return {
    description: followUp.description,
    dueDate: followUp.dueDate,
    contactPersons: new Map(
      followUp.contactPersons.map((cp) => [
        cp.id,
        `${fullName(cp)}${cp.archived ? " (archived)" : cp.movedAway ? " (moved away)" : ""}`,
      ]),
    ),
    users: new Map(followUp.users.map((user) => [user.id, userName(user)])),
    interaction: followUp.interaction,
  };
}

/**
 * What a new Follow-up starts with: the signed-in User, or a copy of an Interaction's people who
 * may still be added (Contact persons not archived and still at the Company, Users not
 * Deactivated), with the signed-in User if none of its Users is left.
 */
function initialValues(from: PlanFrom, me: { id: string; displayName: string }): Values {
  if ("interaction" in from) {
    const { interaction } = from;
    const users = interaction.users.filter((user) => !user.deactivated);
    return {
      description: "",
      dueDate: "",
      contactPersons: new Map(
        interaction.contactPersons
          .filter((cp) => !cp.archived && !cp.movedAway)
          .map((cp) => [cp.id, fullName(cp)]),
      ),
      users: new Map(
        users.length === 0
          ? [[me.id, me.displayName]]
          : users.map((user) => [user.id, user.displayName]),
      ),
      interaction: {
        id: interaction.id,
        kind: interaction.kind,
        happenedAt: interaction.happenedAt,
        archived: false,
      },
    };
  }
  return {
    description: "",
    dueDate: "",
    contactPersons: new Map(from.contactPersons.map((cp) => [cp.id, fullName(cp)])),
    users: new Map([[me.id, me.displayName]]),
    interaction: null,
  };
}

/**
 * Plans a Follow-up at a Company, or edits one (`editing`). Planned from an Interaction, it starts
 * with that Interaction's Contact persons and Users as they are now, linked to it; otherwise with
 * the signed-in User. When editing, everything is filled in as it is, people archived, moved or
 * Deactivated since included: they may stay, and so may a due date that has passed. The Company
 * never changes.
 */
export function FollowUpDialog({
  company,
  onClose,
  ...mode
}: {
  company: { id: string; name: string | undefined };
  onClose: () => void;
} & ({ from: PlanFrom } | { editing: FollowUp })): ReactElement {
  const queryClient = useQueryClient();
  const me = useSignedInUser();
  const editing = "editing" in mode ? mode.editing : undefined;
  const [values, setValues] = useState<Values>(() =>
    "editing" in mode ? valuesOf(mode.editing) : initialValues(mode.from, me),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const today = localDate(new Date());

  const users = useQuery({
    queryKey: ["users"],
    queryFn: ({ signal }) => api.listUsers({}, signal),
  });

  const save = useMutation({
    mutationFn: (change: { plan: FollowUpCreate } | { edit: FollowUpUpdate; id: string }) =>
      "plan" in change
        ? api.planFollowUp(company.id, change.plan)
        : api.updateFollowUp(change.id, change.edit),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["follow-ups"] }),
        queryClient.invalidateQueries({ queryKey: ["history", "follow-up"] }),
      ]);
      onClose();
    },
    onError: (error) => {
      setErrors(toFailure(error).fields);
    },
  });

  function submit(): void {
    const found = check(values, editing?.dueDate, today);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const fields = {
      description: values.description.trim(),
      dueDate: values.dueDate,
      userIds: [...values.users.keys()],
      contactPersonIds: [...values.contactPersons.keys()],
    };
    if (editing === undefined) {
      save.mutate({
        plan: {
          ...fields,
          ...(values.interaction === null ? {} : { interactionId: values.interaction.id }),
        },
      });
    } else {
      save.mutate({
        id: editing.id,
        edit: {
          ...fields,
          interactionId: values.interaction?.id ?? null,
          version: editing.version,
        },
      });
    }
  }

  const toggle =
    (field: "users" | "contactPersons") =>
    (id: string, name: string): void => {
      setValues((v) => {
        const ticked = new Map(v[field]);
        if (ticked.has(id)) ticked.delete(id);
        else ticked.set(id, name);
        return { ...v, [field]: ticked };
      });
    };
  const failure = save.isError ? toFailure(save.error) : undefined;
  const title = editing === undefined ? "Plan follow-up" : "Edit Follow-up";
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
        {values.interaction === null ? null : (
          <p>
            After the {KIND_LABELS[values.interaction.kind]} on{" "}
            {formatMoment(values.interaction.happenedAt)}
            {values.interaction.archived ? " (archived)" : ""}{" "}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setValues((v) => ({ ...v, interaction: null }));
              }}
            >
              Unlink
            </button>
          </p>
        )}
        <ErrorMessage message={errors["interactionId"]} />
        <TextAreaField
          label="What to do *"
          name="description"
          maxLength={DESCRIPTION_MAX_LENGTH}
          value={values.description}
          error={errors["description"]}
          onChange={(description) => {
            setValues((v) => ({ ...v, description }));
          }}
        />
        <Field
          label="Due date"
          name="dueDate"
          type="date"
          required
          // An unchanged due date that has passed may stay.
          min={editing !== undefined && editing.dueDate < today ? editing.dueDate : today}
          value={values.dueDate}
          error={errors["dueDate"]}
          onChange={(dueDate) => {
            setValues((v) => ({ ...v, dueDate }));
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
                      toggle("users")(id, name);
                    }}
                  />
                ))}
          {users.data?.items.map((user) => (
            <Checkbox
              key={user.id}
              label={user.displayName}
              checked={values.users.has(user.id)}
              onChange={() => {
                toggle("users")(user.id, user.displayName);
              }}
            />
          ))}
        </Checkboxes>
        <ContactPersonChoice
          legend="Contact persons"
          companyId={company.id}
          ticked={values.contactPersons}
          onToggle={toggle("contactPersons")}
          error={errors["contactPersonIds"]}
        />
        <ErrorMessage message={failure?.message} />
        <div className="actions">
          <button type="submit" disabled={save.isPending}>
            {editing === undefined ? "Plan follow-up" : "Save"}
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

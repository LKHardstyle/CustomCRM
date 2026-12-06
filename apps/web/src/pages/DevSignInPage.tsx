import {
  devSignInSchema,
  roleLabels,
  roleSchema,
  safeReturnPath,
  type Role,
} from "@customcrm/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useId, useState, type ReactElement } from "react";
import { api } from "../api.ts";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { Field } from "../components/Field.tsx";
import { toFailure, validate, type FormFailure } from "../forms.ts";

/**
 * Development and tests only: sign in as any fake User with any Role, without Entra.
 * The API offers this only when the development sign-in is switched on.
 */
export function DevSignInPage({ returnTo }: { returnTo: string | undefined }): ReactElement {
  const router = useRouter();
  const queryClient = useQueryClient();
  const roleId = useId();
  const [values, setValues] = useState({
    displayName: "Dev User",
    email: "dev.user@example.com",
    entraObjectId: "dev-user-1",
    role: "member" as Role,
  });
  const [failure, setFailure] = useState<FormFailure>({ fields: {}, message: undefined });

  const signIn = useMutation({
    mutationFn: api.devSignIn,
    onSuccess: () => {
      queryClient.clear();
      router.history.push(safeReturnPath(returnTo));
    },
    onError: (error) => {
      setFailure(toFailure(error));
    },
  });

  function submit(): void {
    const checked = validate(devSignInSchema, values);
    if (!checked.ok) {
      setFailure(checked.failure);
      return;
    }
    signIn.mutate(checked.data);
  }

  const set = (key: keyof typeof values) => (value: string) => {
    setValues((previous) => ({ ...previous, [key]: value }));
  };

  return (
    <main>
      <section className="card">
        <h1>Development sign-in</h1>
        <p className="muted">
          Act as any fake User. Works only while the development sign-in is switched on in the API,
          which is never possible in production.
        </p>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Field
            label="Name"
            name="displayName"
            required
            value={values.displayName}
            onChange={set("displayName")}
            error={failure.fields["displayName"]}
          />
          <Field
            label="Email"
            name="email"
            type="email"
            required
            value={values.email}
            onChange={set("email")}
            error={failure.fields["email"]}
          />
          <Field
            label="Entra object ID"
            name="entraObjectId"
            required
            value={values.entraObjectId}
            onChange={set("entraObjectId")}
            error={failure.fields["entraObjectId"]}
          />
          <div className="field">
            <label htmlFor={roleId}>Role</label>
            <select
              id={roleId}
              name="role"
              value={values.role}
              onChange={(event) => {
                set("role")(roleSchema.parse(event.target.value));
              }}
            >
              {roleSchema.options.map((role) => (
                <option key={role} value={role}>
                  {roleLabels[role]}
                </option>
              ))}
            </select>
          </div>
          <ErrorMessage message={failure.message} />
          <div className="actions">
            <button type="submit" disabled={signIn.isPending}>
              Sign in
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

import type { Company, Employee } from "@customcrm/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactElement } from "react";
import { api, ApiError } from "../api.ts";
import { CompanyForm } from "../components/CompanyForm.tsx";
import { CompanyPicker } from "../components/CompanyPicker.tsx";
import { EmployeeForm } from "../components/EmployeeForm.tsx";
import { ErrorMessage } from "../components/ErrorMessage.tsx";
import { toFailure } from "../forms.ts";
import { useCanArchive } from "../signedInUser.ts";

export function CompanyPage({ companyId }: { companyId: string }): ReactElement {
  const company = useQuery({
    queryKey: ["company", companyId],
    queryFn: ({ signal }) => api.getCompany(companyId, signal),
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 1,
  });

  if (company.isPending) return <p>Loading…</p>;
  if (company.isError) {
    const missing = company.error instanceof ApiError && company.error.status === 404;
    return (
      <section>
        <ErrorMessage
          message={missing ? "This company does not exist or was archived." : "Could not load."}
        />
        <Link to="/">Back to companies</Link>
      </section>
    );
  }
  return <CompanyDetails company={company.data} />;
}

function CompanyDetails({ company }: { company: Company }): ReactElement {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["company", company.id] });
    await queryClient.invalidateQueries({ queryKey: ["companies"] });
  };

  const update = useMutation({
    mutationFn: (values: Parameters<typeof api.createCompany>[0]) =>
      api.updateCompany(company.id, { ...values, version: company.version }),
    onSuccess: async () => {
      setEditing(false);
      await refresh();
    },
    onError: async (err) => {
      if (err instanceof ApiError && err.status === 409) await refresh();
    },
  });

  const canArchive = useCanArchive();
  const archive = useMutation({
    mutationFn: () => api.archiveCompany(company.id, company.version),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["companies"] });
      await navigate({ to: "/" });
    },
    onError: async (err) => {
      setError(toFailure(err).message);
      await refresh();
    },
  });

  const address = [
    company.street,
    [company.postalCode, company.city].filter(Boolean).join(" "),
    company.countryCode,
  ]
    .filter((part) => part !== null && part !== "")
    .join(", ");

  return (
    <section>
      <p>
        <Link to="/">← Companies</Link>
      </p>
      <header className="page-header">
        <h1>{company.name}</h1>
        {editing ? null : (
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setEditing(true);
              }}
            >
              Edit
            </button>
            {canArchive ? (
              <button
                type="button"
                className="danger"
                disabled={archive.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Archive ${company.name} and its ${String(company.employeeCount)} employee(s)?`,
                    )
                  ) {
                    archive.mutate();
                  }
                }}
              >
                Archive
              </button>
            ) : null}
          </div>
        )}
      </header>
      <ErrorMessage message={error} />

      {editing ? (
        <div className="card">
          <CompanyForm
            company={company}
            submitLabel="Save company"
            onSubmit={(values) => update.mutateAsync(values)}
            onCancel={() => {
              setEditing(false);
            }}
          />
        </div>
      ) : (
        <dl className="card details">
          <dt>Legal name</dt>
          <dd>{company.legalName ?? "–"}</dd>
          <dt>VAT ID</dt>
          <dd>{company.vatId ?? "–"}</dd>
          <dt>Website</dt>
          <dd>
            {company.website === null ? (
              "–"
            ) : (
              <a href={company.website} target="_blank" rel="noopener noreferrer">
                {company.website}
              </a>
            )}
          </dd>
          <dt>Address</dt>
          <dd>{address === "" ? "–" : address}</dd>
        </dl>
      )}

      <Employees company={company} />
    </section>
  );
}

function Employees({ company }: { company: Company }): ReactElement {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);

  const employees = useQuery({
    queryKey: ["employees", company.id],
    queryFn: ({ signal }) => api.listEmployees(company.id, { limit: 100 }, signal),
  });

  const create = useMutation({
    mutationFn: (values: Parameters<typeof api.createEmployee>[1]) =>
      api.createEmployee(company.id, values),
    onSuccess: async () => {
      setAdding(false);
      await invalidateContacts(queryClient);
    },
  });

  return (
    <section>
      <header className="page-header">
        <h2>Employees ({employees.data?.total ?? company.employeeCount})</h2>
        {adding ? null : (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
            }}
          >
            Add employee
          </button>
        )}
      </header>

      {adding ? (
        <div className="card">
          <EmployeeForm
            submitLabel="Add employee"
            onSubmit={(values) => create.mutateAsync(values)}
            onCancel={() => {
              setAdding(false);
            }}
          />
        </div>
      ) : null}

      <ErrorMessage message={employees.isError ? "Could not load employees." : undefined} />
      <ul className="employees">
        {employees.data?.items.map((employee) => (
          <EmployeeRow key={employee.id} employee={employee} />
        ))}
      </ul>
      {employees.data !== undefined && employees.data.total > employees.data.items.length ? (
        <p>Showing the first {employees.data.items.length} employees.</p>
      ) : null}
    </section>
  );
}

async function invalidateContacts(queryClient: ReturnType<typeof useQueryClient>): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["employees"] }),
    queryClient.invalidateQueries({ queryKey: ["company"] }),
    queryClient.invalidateQueries({ queryKey: ["companies"] }),
  ]);
}

function EmployeeRow({ employee }: { employee: Employee }): ReactElement {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"view" | "edit" | "move">("view");
  const [error, setError] = useState<string | undefined>();

  const update = useMutation({
    mutationFn: (values: Parameters<typeof api.updateEmployee>[1]) =>
      api.updateEmployee(employee.id, values),
    onSuccess: async () => {
      setMode("view");
      setError(undefined);
      await invalidateContacts(queryClient);
    },
    onError: async (err) => {
      setError(toFailure(err).message);
      if (err instanceof ApiError && err.status === 409) await invalidateContacts(queryClient);
    },
  });

  const canArchive = useCanArchive();
  const archive = useMutation({
    mutationFn: () => api.archiveEmployee(employee.id, employee.version),
    onSuccess: () => invalidateContacts(queryClient),
    onError: async (err) => {
      setError(toFailure(err).message);
      await invalidateContacts(queryClient);
    },
  });

  const name = `${employee.firstName} ${employee.lastName}`;

  return (
    <li className="card">
      {mode === "edit" ? (
        <EmployeeForm
          employee={employee}
          submitLabel="Save employee"
          onSubmit={(values) => update.mutateAsync({ ...values, version: employee.version })}
          onCancel={() => {
            setMode("view");
          }}
        />
      ) : (
        <div className="employee">
          <div>
            <strong>{name}</strong>
            {employee.jobTitle === null ? null : <span> · {employee.jobTitle}</span>}
            <div className="muted">
              {[employee.email, employee.phone].filter((v) => v !== null).join(" · ")}
            </div>
          </div>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMode("edit");
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMode(mode === "move" ? "view" : "move");
              }}
            >
              Move
            </button>
            {canArchive ? (
              <button
                type="button"
                className="danger"
                disabled={archive.isPending}
                onClick={() => {
                  if (window.confirm(`Archive ${name}?`)) archive.mutate();
                }}
              >
                Archive
              </button>
            ) : null}
          </div>
        </div>
      )}
      {mode === "move" ? (
        <CompanyPicker
          excludeId={employee.companyId}
          onPick={(companyId, companyName) => {
            if (window.confirm(`Move ${name} to ${companyName}?`)) {
              update.mutate({ companyId, version: employee.version });
            }
          }}
        />
      ) : null}
      {mode === "edit" ? null : <ErrorMessage message={error} />}
    </li>
  );
}

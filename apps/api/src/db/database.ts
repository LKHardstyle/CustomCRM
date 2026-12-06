import { Kysely, PostgresDialect, type ColumnType, type Generated } from "kysely";
import pg from "pg";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

/** Mirrors migrations/0001_contacts.sql. */
export interface CompaniesTable {
  id: Generated<string>;
  name: string;
  legal_name: string | null;
  vat_id: string | null;
  website: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  country_code: string | null;
  archived_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

export interface EmployeesTable {
  id: Generated<string>;
  company_id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  job_title: string | null;
  archived_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

/**
 * Table types for Kysely. Each feature adds its tables here alongside its SQL migration.
 */
export interface Database {
  companies: CompaniesTable;
  employees: EmployeesTable;
}

export type Db = Kysely<Database>;

export function createDb(connectionString: string): Db {
  const pool = new pg.Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // Guard against runaway queries holding connections and locks.
    statement_timeout: 15_000,
    application_name: "customcrm-api",
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

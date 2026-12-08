import type { Role } from "@customcrm/shared";
import { Kysely, PostgresDialect, type ColumnType, type Generated } from "kysely";
import pg from "pg";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

/** Mirrors migrations/0001_contacts.sql, with 0003_contact_persons.sql. */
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

export interface ContactPersonsTable {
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

/** Mirrors migrations/0002_users_sessions.sql. */
export interface UsersTable {
  id: Generated<string>;
  entra_object_id: string;
  display_name: string;
  email: string;
  role: Role;
  deactivated_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
}

export interface SessionsTable {
  id_hash: Buffer;
  user_id: string;
  refresh_token_encrypted: Buffer | null;
  created_at: Generated<Date>;
  last_activity_at: Generated<Date>;
  last_recheck_at: Generated<Date>;
}

/**
 * Table types for Kysely. Each feature adds its tables here alongside its SQL migration.
 */
export interface Database {
  companies: CompaniesTable;
  contact_persons: ContactPersonsTable;
  users: UsersTable;
  sessions: SessionsTable;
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

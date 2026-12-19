import type {
  ContractTerm,
  DealState,
  HistoryChange,
  HistoryKind,
  InteractionDirection,
  InteractionKind,
  InteractionOutcome,
  Relationship,
  Role,
  SearchKind,
} from "@customcrm/shared";
import {
  Kysely,
  PostgresDialect,
  type ColumnType,
  type Generated,
  type GeneratedAlways,
} from "kysely";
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
  /** Set when archived (0004_history.sql): on their own (false) or along with their Company. */
  archived_along_with_company: boolean | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

/**
 * Mirrors migrations/0004_history.sql, 0006_history_notes.sql, 0008_interaction_history.sql,
 * 0013_follow_ups.sql, 0015_deals.sql, 0016_contracts.sql, 0021_crm_authored_history.sql and
 * 0023_supply_tidying.sql.
 * Rows are never updated or deleted (ADR 0005). Exactly one of the record ids is set.
 */
export interface HistoryEntriesTable {
  id: Generated<string>;
  company_id: string | null;
  contact_person_id: string | null;
  interaction_id: string | null;
  follow_up_id: string | null;
  deal_id: string | null;
  contract_id: string | null;
  supply_id: string | null;
  kind: HistoryKind;
  /** The User who made the change; null when the CRM made it (0021_crm_authored_history.sql). */
  user_id: string | null;
  seq: Generated<string>;
  at: Generated<Date>;
  /** Written as JSON text, read back parsed. */
  changes: ColumnType<HistoryChange[], string, never>;
  cascaded_from: string | null;
  /** An Admin's note on an archive or restore; never on a cascaded entry. */
  note: string | null;
  /** On a Company's entry: the Deal whose change changed its Relationships. */
  cause_deal_id: string | null;
  /** On a Company's entry: the Contract whose change changed its Relationships. */
  cause_contract_id: string | null;
}

/** Mirrors migrations/0007_interactions.sql, 0009_unanswered.sql and 0010_archived_interactions.sql. */
export interface InteractionsTable {
  id: Generated<string>;
  company_id: string;
  kind: InteractionKind;
  direction: InteractionDirection;
  outcome: InteractionOutcome;
  happened_at: Date;
  summary: string | null;
  logged_by: string;
  /** A User who took part marked it answered by hand. */
  marked_answered: Generated<boolean>;
  archived_at: Date | null;
  /** Set when archived: on its own (false) or along with its Company (true). */
  archived_along_with_company: boolean | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

export interface InteractionContactPersonsTable {
  interaction_id: string;
  contact_person_id: string;
}

export interface InteractionUsersTable {
  interaction_id: string;
  user_id: string;
}

/** Mirrors migrations/0013_follow_ups.sql. */
export interface FollowUpsTable {
  id: Generated<string>;
  company_id: string;
  description: string;
  /** A calendar day; read back as `YYYY-MM-DD` text (see `followUpRows`), never as a Date. */
  due_on: ColumnType<string, string, string>;
  interaction_id: string | null;
  created_by: string;
  /** Who marked it Done and when: both set or both null. */
  done_at: Date | null;
  done_by: string | null;
  archived_at: Date | null;
  /** Set when archived: on its own (false) or along with its Company (true). */
  archived_along_with_company: boolean | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

export interface FollowUpContactPersonsTable {
  follow_up_id: string;
  contact_person_id: string;
}

export interface FollowUpUsersTable {
  follow_up_id: string;
  user_id: string;
}

/** Mirrors migrations/0011_company_owners.sql. */
export interface CompanyOwnersTable {
  company_id: string;
  user_id: string;
}

/** Mirrors migrations/0012_company_relationships.sql and 0015_deals.sql. */
export interface CompanyRelationshipsTable {
  company_id: string;
  relationship: Relationship;
  exclusive_group: GeneratedAlways<string>;
  /** Set by hand (true), or following from the Company's Deals and Contracts (false). */
  set_by_hand: Generated<boolean>;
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
/** Mirrors migrations/0014_catalogue.sql. */
export interface ProductsTable {
  id: Generated<string>;
  name: string;
  price: number;
  retired_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

/** Mirrors migrations/0014_catalogue.sql. Positions are 1, 2, 3, … at the end of a transaction. */
export interface StagesTable {
  id: Generated<string>;
  name: string;
  position: number;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

/** Mirrors migrations/0014_catalogue.sql: exactly one row. */
export interface SettingsTable {
  id: Generated<boolean>;
  one_time_period_months: number;
  updated_at: Timestamp;
}

/** Mirrors migrations/0015_deals.sql, 0018_deal_decisions.sql and 0022_archived_deals_and_contracts.sql. */
export interface DealsTable {
  id: Generated<string>;
  company_id: string;
  title: string;
  /** A calendar day; read back as `YYYY-MM-DD` text, never as a Date. */
  expected_close_on: ColumnType<string, string, string>;
  state: Generated<DealState>;
  /** Set while open, and only then. */
  stage_id: string | null;
  /** numeric(5, 2): read back as text. */
  discount_percent: ColumnType<string | null, string | null, string | null>;
  discount_amount: number | null;
  /** Who won or lost it, and when: set exactly when it is no longer open. */
  decided_by: ColumnType<string | null, string | null | undefined, string | null>;
  decided_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  archived_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** Set when archived: on its own (false) or along with its Company (true). */
  archived_along_with_company: ColumnType<
    boolean | null,
    boolean | null | undefined,
    boolean | null
  >;
  created_by: string;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

export interface DealUsersTable {
  deal_id: string;
  user_id: string;
}

export interface DealLinesTable {
  deal_id: string;
  product_id: string;
  position: number;
  /** numeric(12, 3): read back as text. */
  quantity: ColumnType<string, string, string>;
  price: number;
}

/** Mirrors migrations/0016_contracts.sql and 0022_archived_deals_and_contracts.sql. */
export interface ContractsTable {
  id: Generated<string>;
  company_id: string;
  kind: "sales" | "supplier" | "partnership";
  /** Sales and supplier Contracts only. */
  term: ContractTerm | null;
  /** Calendar days; read back as `YYYY-MM-DD` text, never as a Date. */
  starts_on: ColumnType<string, string, string>;
  ends_on: ColumnType<string | null, string | null | undefined, string | null>;
  runs_until: ColumnType<string | null, string | null | undefined, string | null>;
  /** numeric(5, 2): read back as text. */
  discount_percent: ColumnType<string | null, string | null, string | null>;
  discount_amount: number | null;
  about: ColumnType<string | null, string | null | undefined, string | null>;
  accomplishes: ColumnType<string | null, string | null | undefined, string | null>;
  deal_id: ColumnType<string | null, string | null | undefined, string | null>;
  archived_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** Set when archived: on its own (false) or along with its Company (true). */
  archived_along_with_company: ColumnType<
    boolean | null,
    boolean | null | undefined,
    boolean | null
  >;
  created_by: string;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

/** Mirrors migrations/0016_contracts.sql and 0017_supplies.sql (the reference to Supplies). */
export interface ContractLinesTable {
  contract_id: string;
  /** Sales Contracts only. */
  product_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** Supplier Contracts only. */
  supply_id: ColumnType<string | null, string | null | undefined, string | null>;
  position: number;
  /** numeric(12, 3): read back as text. */
  quantity: ColumnType<string, string, string>;
  price: number;
}

/** Mirrors migrations/0017_supplies.sql and 0023_supply_tidying.sql. */
export interface SuppliesTable {
  id: Generated<string>;
  unit: string;
  /** The Supply it was merged into; it then has no names and no Contract lines. */
  merged_into: ColumnType<string | null, never, string>;
  created_by: string;
  created_at: Generated<Date>;
  updated_at: Timestamp;
  version: Generated<number>;
}

/** Mirrors migrations/0017_supplies.sql: one primary name per Supply, any number of others. */
export interface SupplyNamesTable {
  supply_id: string;
  name: string;
  is_primary: boolean;
  created_at: Generated<Date>;
}

/**
 * Mirrors migrations/0024_search.sql: one row per searchable record, written only by the triggers
 * on the source tables (ADR 0008). The API only reads it.
 */
export interface SearchEntriesTable {
  kind: ColumnType<SearchKind, never, never>;
  record_id: ColumnType<string, never, never>;
  company_id: ColumnType<string | null, never, never>;
  name_text: ColumnType<string, never, never>;
  other_text: ColumnType<string, never, never>;
  archived: ColumnType<boolean, never, never>;
  finished: ColumnType<boolean, never, never>;
  words: ColumnType<string, never, never>;
  /** A Follow-up's due day (0027_search_follow_ups.sql); null for every other kind. */
  due_on: ColumnType<string | null, never, never>;
  /** 0028_search_interactions.sql: an Interaction's sort key; null for every other kind. */
  happened_at: ColumnType<Date | null, never, never>;
}

export interface Database {
  companies: CompaniesTable;
  contracts: ContractsTable;
  contract_lines: ContractLinesTable;
  deals: DealsTable;
  deal_lines: DealLinesTable;
  deal_users: DealUsersTable;
  company_owners: CompanyOwnersTable;
  company_relationships: CompanyRelationshipsTable;
  contact_persons: ContactPersonsTable;
  follow_ups: FollowUpsTable;
  follow_up_contact_persons: FollowUpContactPersonsTable;
  follow_up_users: FollowUpUsersTable;
  history_entries: HistoryEntriesTable;
  interactions: InteractionsTable;
  interaction_contact_persons: InteractionContactPersonsTable;
  interaction_users: InteractionUsersTable;
  products: ProductsTable;
  settings: SettingsTable;
  stages: StagesTable;
  supplies: SuppliesTable;
  supply_names: SupplyNamesTable;
  search_entries: SearchEntriesTable;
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

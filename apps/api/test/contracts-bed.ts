import {
  companySchema,
  contractPageSchema,
  contractSchema,
  historyPageSchema,
  type Company,
  type Contract,
  type ContractPage,
  type HistoryEntry,
  type HistoryPage,
  type Relationship,
  type SalesContract,
  type SupplierContract,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import type { InteractionsBed } from "./interactions-bed.ts";

/** Helpers for Contract tests, over the same bed as the Interaction tests. */
export interface ContractHelpers {
  /** A Company that Ada owns, made by an Admin, with these Relationships set by hand. */
  ownedCompany: (name?: string, relationships?: Relationship[]) => Promise<Company>;
  company: (id: string) => Promise<Company>;
  companyHistory: (id: string) => Promise<HistoryEntry[]>;
  enter: (companyId: string, body: object) => Promise<LightMyRequestResponse>;
  /** Enters one and expects it to be entered. */
  entered: (companyId: string, body: object) => Promise<Contract>;
  edit: (id: string, body: object) => Promise<LightMyRequestResponse>;
  /** Edits one and expects it to be edited. */
  edited: (id: string, body: object) => Promise<Contract>;
  /** Ends a partnership Contract by hand. */
  endIt: (id: string, body: object) => Promise<LightMyRequestResponse>;
  /** Ends one and expects it to be ended. */
  end: (id: string, body: object) => Promise<Contract>;
  contract: (id: string) => Promise<Contract>;
  contracts: (companyId: string) => Promise<ContractPage>;
  history: (id: string) => Promise<HistoryPage>;
  /** Sets the one-time period, as an Admin. */
  setPeriod: (months: number) => Promise<void>;
}

/** The Contract, which must be a sales Contract. */
export function asSales(contract: Contract): SalesContract {
  if (contract.kind !== "sales") throw new Error(`Expected a sales Contract, got ${contract.kind}`);
  return contract;
}

/** The Contract, which must be a supplier Contract. */
export function asSupplier(contract: Contract): SupplierContract {
  if (contract.kind !== "supplier") {
    throw new Error(`Expected a supplier Contract, got ${contract.kind}`);
  }
  return contract;
}

export function contractHelpers(t: InteractionsBed): ContractHelpers {
  const helpers: ContractHelpers = {
    ownedCompany: async (name = "Globex", relationships = []) => {
      const res = await t.asAdmin("/companies", { name, ownerIds: [t.ada.id] });
      expect(res.statusCode).toBe(201);
      const { id } = companySchema.parse(res.json());
      await t.setByHand(id, relationships);
      return helpers.company(id);
    },
    company: async (id) => {
      const res = await t.call("GET", `/companies/${id}`);
      expect(res.statusCode).toBe(200);
      return companySchema.parse(res.json());
    },
    companyHistory: async (id) => {
      const res = await t.call("GET", `/companies/${id}/history`);
      expect(res.statusCode).toBe(200);
      return historyPageSchema.parse(res.json()).items;
    },
    enter: (companyId, body) => t.call("POST", `/companies/${companyId}/contracts`, body),
    entered: async (companyId, body) => {
      const res = await helpers.enter(companyId, body);
      expect(res.statusCode).toBe(201);
      return contractSchema.parse(res.json());
    },
    edit: (id, body) => t.call("PATCH", `/contracts/${id}`, body),
    edited: async (id, body) => {
      const res = await helpers.edit(id, body);
      expect(res.statusCode).toBe(200);
      return contractSchema.parse(res.json());
    },
    endIt: (id, body) => t.call("POST", `/contracts/${id}/end`, body),
    end: async (id, body) => {
      const res = await helpers.endIt(id, body);
      expect(res.statusCode).toBe(200);
      return contractSchema.parse(res.json());
    },
    contract: async (id) => {
      const res = await t.call("GET", `/contracts/${id}`);
      expect(res.statusCode).toBe(200);
      return contractSchema.parse(res.json());
    },
    contracts: async (companyId) => {
      const res = await t.call("GET", `/companies/${companyId}/contracts`);
      expect(res.statusCode).toBe(200);
      return contractPageSchema.parse(res.json());
    },
    history: async (id) => {
      const res = await t.call("GET", `/contracts/${id}/history`);
      expect(res.statusCode).toBe(200);
      return historyPageSchema.parse(res.json());
    },
    setPeriod: async (months) => {
      const res = await t.asAdmin("/settings/one-time-period", { months }, "PUT");
      expect(res.statusCode).toBe(200);
    },
  };
  return helpers;
}

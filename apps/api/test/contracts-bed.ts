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
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import type { InteractionsBed } from "./interactions-bed.ts";

/** Helpers for Contract tests, over the same bed as the Interaction tests. */
export interface ContractHelpers {
  /** A Company that Ada owns, made by an Admin, with these Relationships set by hand. */
  ownedCompany: (name?: string, relationships?: string[]) => Promise<Company>;
  company: (id: string) => Promise<Company>;
  companyHistory: (id: string) => Promise<HistoryEntry[]>;
  enter: (companyId: string, body: object) => Promise<LightMyRequestResponse>;
  /** Enters one and expects it to be entered. */
  entered: (companyId: string, body: object) => Promise<Contract>;
  edit: (id: string, body: object) => Promise<LightMyRequestResponse>;
  /** Edits one and expects it to be edited. */
  edited: (id: string, body: object) => Promise<Contract>;
  contract: (id: string) => Promise<Contract>;
  contracts: (companyId: string) => Promise<ContractPage>;
  history: (id: string) => Promise<HistoryPage>;
  /** Sets the one-time period, as an Admin. */
  setPeriod: (months: number) => Promise<void>;
}

export function contractHelpers(t: InteractionsBed): ContractHelpers {
  const helpers: ContractHelpers = {
    ownedCompany: async (name = "Globex", relationships = []) => {
      const res = await t.asAdmin("/companies", { name, ownerIds: [t.ada.id], relationships });
      expect(res.statusCode).toBe(201);
      return companySchema.parse(res.json());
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

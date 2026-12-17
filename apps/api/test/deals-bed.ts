import {
  dealPageSchema,
  dealSchema,
  historyPageSchema,
  productSchema,
  stageListSchema,
  type Deal,
  type DealPage,
  type HistoryPage,
  type Product,
  type Stage,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import type { InteractionsBed } from "./interactions-bed.ts";

/** Helpers for Deal tests, over the same bed as the Interaction tests. */
export interface DealHelpers {
  /** Adds a Product, as an Admin. */
  product: (name: string, price: number) => Promise<Product>;
  /** Edits a Product, as an Admin. */
  editProduct: (id: string, body: object) => Promise<Product>;
  /** The Stages in order. */
  stages: () => Promise<Stage[]>;
  open: (companyId: string, body: object) => Promise<LightMyRequestResponse>;
  /** Opens one and expects it to be opened. */
  opened: (companyId: string, body: object) => Promise<Deal>;
  edit: (id: string, body: object) => Promise<LightMyRequestResponse>;
  /** Edits one and expects it to be edited. */
  edited: (id: string, body: object) => Promise<Deal>;
  /** Loses one, as whoever is signed in. */
  lose: (id: string, body: object) => Promise<LightMyRequestResponse>;
  /** Loses one and expects it to be lost. */
  lost: (id: string, body: object) => Promise<Deal>;
  deal: (id: string) => Promise<Deal>;
  deals: (companyId: string) => Promise<DealPage>;
  history: (id: string) => Promise<HistoryPage>;
}

export function dealHelpers(t: InteractionsBed): DealHelpers {
  const helpers: DealHelpers = {
    product: async (name, price) => {
      const res = await t.asAdmin("/products", { name, price });
      expect(res.statusCode).toBe(201);
      return productSchema.parse(res.json());
    },
    editProduct: async (id, body) => {
      const res = await t.asAdmin(`/products/${id}`, body, "PATCH");
      expect(res.statusCode).toBe(200);
      return productSchema.parse(res.json());
    },
    stages: async () => {
      const res = await t.call("GET", "/stages");
      expect(res.statusCode).toBe(200);
      return stageListSchema.parse(res.json()).items;
    },
    open: (companyId, body) => t.call("POST", `/companies/${companyId}/deals`, body),
    opened: async (companyId, body) => {
      const res = await helpers.open(companyId, body);
      expect(res.statusCode).toBe(201);
      return dealSchema.parse(res.json());
    },
    edit: (id, body) => t.call("PATCH", `/deals/${id}`, body),
    edited: async (id, body) => {
      const res = await helpers.edit(id, body);
      expect(res.statusCode).toBe(200);
      return dealSchema.parse(res.json());
    },
    lose: (id, body) => t.call("POST", `/deals/${id}/lose`, body),
    lost: async (id, body) => {
      const res = await helpers.lose(id, body);
      expect(res.statusCode).toBe(200);
      return dealSchema.parse(res.json());
    },
    deal: async (id) => {
      const res = await t.call("GET", `/deals/${id}`);
      expect(res.statusCode).toBe(200);
      return dealSchema.parse(res.json());
    },
    deals: async (companyId) => {
      const res = await t.call("GET", `/companies/${companyId}/deals`);
      expect(res.statusCode).toBe(200);
      return dealPageSchema.parse(res.json());
    },
    history: async (id) => {
      const res = await t.call("GET", `/deals/${id}/history`);
      expect(res.statusCode).toBe(200);
      return historyPageSchema.parse(res.json());
    },
  };
  return helpers;
}

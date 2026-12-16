import {
  followUpPageSchema,
  followUpSchema,
  historyPageSchema,
  type FollowUp,
  type FollowUpPage,
  type HistoryPage,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import type { InteractionsBed } from "./interactions-bed.ts";

/** Helpers for Follow-up tests, over the same bed as the Interaction tests. */
export interface FollowUpHelpers {
  plan: (companyId: string, body: object) => Promise<LightMyRequestResponse>;
  /** Plans one and expects it to be planned. */
  planned: (companyId: string, body: object) => Promise<FollowUp>;
  edit: (id: string, body: object) => Promise<LightMyRequestResponse>;
  /** Edits one and expects it to be edited. */
  edited: (id: string, body: object) => Promise<FollowUp>;
  followUps: (path: string) => Promise<FollowUpPage>;
  history: (id: string) => Promise<HistoryPage>;
}

export function followUpHelpers(t: InteractionsBed): FollowUpHelpers {
  const helpers: FollowUpHelpers = {
    plan: (companyId, body) => t.call("POST", `/companies/${companyId}/follow-ups`, body),
    planned: async (companyId, body) => {
      const res = await helpers.plan(companyId, body);
      expect(res.statusCode).toBe(201);
      return followUpSchema.parse(res.json());
    },
    edit: (id, body) => t.call("PATCH", `/follow-ups/${id}`, body),
    edited: async (id, body) => {
      const res = await helpers.edit(id, body);
      expect(res.statusCode).toBe(200);
      return followUpSchema.parse(res.json());
    },
    followUps: async (path) => {
      const res = await t.call("GET", path);
      expect(res.statusCode).toBe(200);
      return followUpPageSchema.parse(res.json());
    },
    history: async (id) => {
      const res = await t.call("GET", `/follow-ups/${id}/history`);
      expect(res.statusCode).toBe(200);
      return historyPageSchema.parse(res.json());
    },
  };
  return helpers;
}

import { companySchema, dealPipelineSchema, type DealPipeline } from "@customcrm/shared";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { dealHelpers } from "./deals-bed.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * The pipeline (#84): open Deals grouped by Stage, in the Stages' order, with each Stage's count
 * and total; filtered by Stage and User; and won and lost Deals listed too.
 */
describe.runIf(url)("The pipeline", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, asAdmin } = t;
  const { product, stages, opened, edited, lost } = dealHelpers(t);

  async function pipeline(query = ""): Promise<DealPipeline> {
    const res = await call("GET", `/deals${query}`);
    expect(res.statusCode).toBe(200);
    return dealPipelineSchema.parse(res.json());
  }

  /** Each Stage's name, count and total. */
  const groups = (list: DealPipeline) =>
    list.stages.map((group) => [group.stage.name, group.count, group.total]);
  const titles = (list: DealPipeline) => list.items.map((deal) => deal.title);

  /**
   * Globex, owned by Ada so she may lose its Deals, and three open Deals: "Small" (1 Licence at
   * 1,000) and "Discounted" (3 Licences, 10% off) in Qualified, and "Big" (5 Licences) in
   * Negotiation, closing in that order of date.
   */
  async function threeDeals() {
    const admin = await asAdmin("/companies", { name: "Globex", ownerIds: [t.ada.id] });
    expect(admin.statusCode).toBe(201);
    const globex = companySchema.parse(admin.json());
    const licence = await product("Licence", 1_000);
    const [qualified, , negotiation] = await stages();
    const open = (title: string, body: object) =>
      opened(globex.id, {
        title,
        lines: [{ productId: licence.id, quantity: 1 }],
        ...body,
      });
    const big = await open("Big", {
      expectedCloseDate: "2027-01-10",
      stageId: negotiation?.id,
      lines: [{ productId: licence.id, quantity: 5 }],
    });
    const discounted = await open("Discounted", {
      expectedCloseDate: "2027-02-01",
      lines: [{ productId: licence.id, quantity: 3 }],
      discount: { kind: "percent", value: 10 },
    });
    const small = await open("Small", { expectedCloseDate: "2027-01-15" });
    return { globex, licence, qualified, negotiation, big, discounted, small };
  }

  it("groups open Deals by Stage, in the Stages' order, with each Stage's count and total", async () => {
    await threeDeals();

    const list = await pipeline();

    // 1,000 + (3,000 − 10%) = 3,700 in Qualified; 5,000 in Negotiation; Proposal is empty.
    expect(groups(list)).toEqual([
      ["Qualified", 2, 3_700],
      ["Proposal", 0, 0],
      ["Negotiation", 1, 5_000],
    ]);
    expect(list.currency).toBe("EUR");
    // By Stage, then by expected close date.
    expect(titles(list)).toEqual(["Small", "Discounted", "Big"]);
    expect(list.total).toBe(3);
  });

  it("follows the Stages when an Admin reorders them, and a Deal when it moves", async () => {
    const { small, negotiation } = await threeDeals();
    const res = await asAdmin(
      `/stages/${negotiation?.id ?? ""}`,
      { version: 1, position: 1 },
      "PATCH",
    );
    expect(res.statusCode).toBe(200);
    const [, , proposal] = await stages();
    await edited(small.id, { version: 1, stageId: proposal?.id });

    const list = await pipeline();

    expect(groups(list)).toEqual([
      ["Negotiation", 1, 5_000],
      ["Qualified", 1, 2_700],
      ["Proposal", 1, 1_000],
    ]);
    expect(titles(list)).toEqual(["Big", "Discounted", "Small"]);
  });

  it("narrows to one User's Deals, counting only theirs", async () => {
    const { big } = await threeDeals();
    const ben = await colleague();
    await edited(big.id, { version: 1, userIds: [ben.id, t.ada.id] });
    const { globex } = { globex: big.company };
    const licence = await product("Support", 500);
    await opened(globex.id, {
      title: "Ben's own",
      expectedCloseDate: "2027-03-01",
      userIds: [ben.id],
      lines: [{ productId: licence.id, quantity: 1 }],
    });

    const bens = await pipeline(`?userId=${ben.id}`);

    expect(titles(bens)).toEqual(["Ben's own", "Big"]);
    expect(groups(bens)).toEqual([
      ["Qualified", 1, 500],
      ["Proposal", 0, 0],
      ["Negotiation", 1, 5_000],
    ]);
    expect(bens.total).toBe(2);
    expect(titles(await pipeline(`?userId=${t.ada.id}`))).toEqual(["Small", "Discounted", "Big"]);
  });

  it("narrows to one Stage", async () => {
    const { qualified } = await threeDeals();

    const list = await pipeline(`?stageId=${qualified?.id ?? ""}`);

    expect(titles(list)).toEqual(["Small", "Discounted"]);
    expect(groups(list)).toEqual([
      ["Qualified", 2, 3_700],
      ["Proposal", 0, 0],
      ["Negotiation", 0, 0],
    ]);
  });

  it("lists lost Deals on request, and leaves them out of the open pipeline", async () => {
    const { big, small } = await threeDeals();
    await lost(big.id, { version: 1 });
    await lost(small.id, { version: 1 });

    const open = await pipeline();
    expect(titles(open)).toEqual(["Discounted"]);
    expect(groups(open)).toEqual([
      ["Qualified", 1, 2_700],
      ["Proposal", 0, 0],
      ["Negotiation", 0, 0],
    ]);

    const lostOnes = await pipeline("?state=lost");
    expect(lostOnes.items.map((deal) => [deal.title, deal.state, deal.total]).sort()).toEqual([
      ["Big", "lost", 5_000],
      ["Small", "lost", 1_000],
    ]);
    expect(lostOnes.total).toBe(2);
    // No lost Deal stands in a Stage.
    expect(groups(lostOnes).map(([, count]) => count)).toEqual([0, 0, 0]);
    expect(titles(await pipeline("?state=won"))).toEqual([]);

    const both = await pipeline("?state=won&state=lost&state=open");
    expect(titles(both)).toEqual(["Discounted", ...titles(lostOnes)]);
  });

  it("pages through the Deals, while the Stages count them all", async () => {
    await threeDeals();

    const first = await pipeline("?limit=2");
    const second = await pipeline("?limit=2&offset=2");

    expect(titles(first)).toEqual(["Small", "Discounted"]);
    expect(titles(second)).toEqual(["Big"]);
    expect(groups(second)).toEqual(groups(first));
    expect(second.total).toBe(3);
  });

  it("leaves out the Deals of archived Companies", async () => {
    const { globex } = await threeDeals();
    const res = await asAdmin(`/companies/${globex.id}/archive`, { version: globex.version });
    expect(res.statusCode).toBe(204);

    const list = await pipeline();

    expect(list.items).toEqual([]);
    expect(groups(list).map(([, count]) => count)).toEqual([0, 0, 0]);
  });

  it("refuses an unknown state", async () => {
    expect(t.invalidPaths(await call("GET", "/deals?state=closed"))).toEqual(["/state"]);
  });
});

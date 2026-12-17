import { describe, expect, it } from "vitest";
import { contractHelpers } from "./contracts-bed.ts";
import { testDatabaseUrl } from "./db.ts";
import { interactionsBed } from "./interactions-bed.ts";

const url = testDatabaseUrl();

/**
 * Partner follows from partnership Contracts (#89, ADR 0007): a Partner while one is running, and
 * nothing once none is; there is no Former partner. The server's today is 2026-12-09.
 */
describe.runIf(url)("Relationships from partnership Contracts", () => {
  const t = interactionsBed(url ?? "");
  const { ownedCompany, company, companyHistory, entered, edited, end } = contractHelpers(t);

  function partnership(companyId: string, startDate = "2026-02-01") {
    return entered(companyId, {
      kind: "partnership",
      startDate,
      about: "Joint stand at the trade fair",
      accomplishes: "Leads from their visitors",
    });
  }

  it("makes a Company a Partner while a partnership Contract runs, naming it as the cause", async () => {
    const globex = await ownedCompany("Globex", ["supplier"]);

    const running = await partnership(globex.id);

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["partner", "supplier"]);
    expect(after.relationshipsSetByHand).toEqual(["supplier"]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [{ field: "relationships", old: null, new: "partner" }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("makes a Partner no Partner once its partnership Contract is ended, naming it as the cause", async () => {
    const globex = await ownedCompany();
    const running = await partnership(globex.id);

    await end(running.id, { version: running.version, endDate: "2026-12-09" });

    const after = await company(globex.id);
    expect(after.relationships).toEqual([]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      kind: "edited",
      author: { id: t.ada.id },
      changes: [{ field: "relationships", old: "partner", new: null }],
      cause: { kind: "contract", id: running.id },
    });
  });

  it("keeps a Partner while another partnership Contract still runs", async () => {
    const globex = await ownedCompany();
    const first = await partnership(globex.id);
    await partnership(globex.id);

    await end(first.id, { version: first.version, endDate: "2026-12-09" });

    expect((await company(globex.id)).relationships).toEqual(["partner"]);
  });

  it("replaces Partner set by hand: it follows from the Contract, recorded by the CRM, and goes when the Contract ends", async () => {
    const globex = await ownedCompany("Globex", ["partner"]);
    const before = await companyHistory(globex.id);

    const running = await partnership(globex.id);
    const following = await company(globex.id);
    expect(following.relationships).toEqual(["partner"]);
    expect(following.relationshipsSetByHand).toEqual([]);
    const history = await companyHistory(globex.id);
    expect(history.slice(1)).toEqual(before);
    expect(history[0]).toMatchObject({
      kind: "edited",
      author: null,
      changes: [{ field: "relationshipsSetByHand", old: "partner", new: null }],
      cause: { kind: "contract", id: running.id },
    });

    await end(running.id, { version: running.version, endDate: "2026-12-09" });
    expect((await company(globex.id)).relationships).toEqual([]);
  });

  it("doesn't count a partnership Contract starting tomorrow today", async () => {
    const globex = await ownedCompany("Globex", ["partner"]);
    const before = await companyHistory(globex.id);

    await partnership(globex.id, "2026-12-10");

    const after = await company(globex.id);
    expect(after.relationships).toEqual(["partner"]);
    expect(after.relationshipsSetByHand).toEqual(["partner"]);
    expect(await companyHistory(globex.id)).toHaveLength(before.length);
  });

  it("takes Partner away when the only running partnership Contract's start date moves past today", async () => {
    const globex = await ownedCompany();
    const running = await partnership(globex.id);
    expect((await company(globex.id)).relationships).toEqual(["partner"]);

    await edited(running.id, { version: running.version, startDate: "2027-01-01" });

    expect((await company(globex.id)).relationships).toEqual([]);
    const [latest] = await companyHistory(globex.id);
    expect(latest).toMatchObject({
      changes: [{ field: "relationships", old: "partner", new: null }],
      cause: { kind: "contract", id: running.id },
    });
  });
});

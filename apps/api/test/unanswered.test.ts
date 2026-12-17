import {
  historyPageSchema,
  interactionDirectionSchema,
  interactionKindSchema,
  interactionOutcomeSchema,
  interactionSchema,
  isProblem,
  problemSchema,
  type ContactPerson,
  type Interaction,
} from "@customcrm/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./db.ts";
import { BEN, interactionsBed, MINUTE, NOW } from "./interactions-bed.ts";
import { signIn } from "./sign-in.ts";

const url = testDatabaseUrl();

/** A moment `minutes` before the server's clock. */
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * MINUTE).toISOString();

/** Monday, when the email goes out, and later moments that week. */
const MONDAY = ago(3 * 24 * 60);
const TUESDAY = ago(2 * 24 * 60);
const SUNDAY_BEFORE = ago(4 * 24 * 60);

/** Unanswered Interactions (#52): worked out from the Interactions, or marked answered by hand. */
describe.runIf(url)("Unanswered Interactions", () => {
  const t = interactionsBed(url ?? "");
  const { call, colleague, createCompany, createContactPerson, logBody, logged, invalidPaths } = t;

  async function read(id: string): Promise<Interaction> {
    const res = await call("GET", `/interactions/${id}`);
    expect(res.statusCode).toBe(200);
    return interactionSchema.parse(res.json());
  }

  /** Globex, with Maria and Tom, and Anna's email to both on Monday. Anna is the signed-in User. */
  async function emailOnMonday(): Promise<{
    globexId: string;
    maria: ContactPerson;
    tom: ContactPerson;
    email: Interaction;
  }> {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const tom = await createContactPerson(globex.id, "Tom", "Meier");
    const email = await logged(
      globex.id,
      logBody(maria, { contactPersonIds: [maria.id, tom.id], kind: "email", happenedAt: MONDAY }),
    );
    return { globexId: globex.id, maria, tom, email };
  }

  /** Logs what they did back: by default a reached incoming email on Tuesday. */
  async function reply(
    globexId: string,
    from: ContactPerson,
    extra: object = {},
  ): Promise<Interaction> {
    return logged(
      globexId,
      logBody(from, { kind: "email", direction: "incoming", happenedAt: TUESDAY, ...extra }),
    );
  }

  it("an outgoing email is Unanswered until Maria emails back", async () => {
    const { globexId, maria, email } = await emailOnMonday();
    expect(email.unanswered).toBe(true);

    const answer = await reply(globexId, maria);
    expect(answer.unanswered).toBe(false);
    expect((await read(email.id)).unanswered).toBe(false);
  });

  it("is answered when Maria calls back and is reached", async () => {
    const { globexId, maria, email } = await emailOnMonday();
    await reply(globexId, maria, { kind: "call" });
    expect((await read(email.id)).unanswered).toBe(false);
  });

  it("is answered when Tom, the other Contact person it was aimed at, replies", async () => {
    const { globexId, tom, email } = await emailOnMonday();
    await reply(globexId, tom);
    expect((await read(email.id)).unanswered).toBe(false);
  });

  it("stays Unanswered when another Globex Contact person replies", async () => {
    const { globexId, email } = await emailOnMonday();
    const peter = await createContactPerson(globexId, "Peter", "Gibbons");
    await reply(globexId, peter);
    expect((await read(email.id)).unanswered).toBe(true);
  });

  it("stays Unanswered when Anna calls Maria and reaches her", async () => {
    const { globexId, maria, email } = await emailOnMonday();
    await reply(globexId, maria, { kind: "call", direction: "outgoing" });
    expect((await read(email.id)).unanswered).toBe(true);
  });

  it("stays Unanswered after an incoming Interaction from before the email", async () => {
    const { globexId, maria, email } = await emailOnMonday();
    await reply(globexId, maria, { happenedAt: SUNDAY_BEFORE });
    expect((await read(email.id)).unanswered).toBe(true);
  });

  it("stays Unanswered when Maria's call back reached nobody", async () => {
    const { globexId, maria, email } = await emailOnMonday();
    await reply(globexId, maria, { kind: "call", outcome: "not-reached" });
    expect((await read(email.id)).unanswered).toBe(true);
  });

  it("an outgoing call is Unanswered if it reached nobody, and never if it reached someone", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const notReached = await logged(globex.id, logBody(maria, { outcome: "not-reached" }));
    const reached = await logged(globex.id, logBody(maria, { outcome: "reached" }));
    expect(notReached.unanswered).toBe(true);
    expect(reached.unanswered).toBe(false);
  });

  it("meetings, other contact and incoming Interactions are never Unanswered", async () => {
    const globex = await createCompany();
    const maria = await createContactPerson(globex.id);
    const never = [
      { kind: "meeting", outcome: "reached" },
      { kind: "meeting", outcome: "not-reached" },
      { kind: "other", outcome: "not-reached" },
      { kind: "email", direction: "incoming" },
      { kind: "call", direction: "incoming", outcome: "not-reached" },
    ];
    for (const facts of never) {
      expect(
        (await logged(globex.id, logBody(maria, facts))).unanswered,
        JSON.stringify(facts),
      ).toBe(false);
    }
  });

  it("follows edits: of the reply's moment, direction, outcome and Contact persons, and of the email", async () => {
    const { globexId, maria, email } = await emailOnMonday();
    const peter = await createContactPerson(globexId, "Peter", "Gibbons");
    let answer = await reply(globexId, maria);
    const editAnswer = async (body: object): Promise<void> => {
      const res = await call("PATCH", `/interactions/${answer.id}`, {
        ...body,
        version: answer.version,
      });
      expect(res.statusCode).toBe(200);
      answer = interactionSchema.parse(res.json());
    };
    const unanswered = async (): Promise<boolean> => (await read(email.id)).unanswered;

    await editAnswer({ happenedAt: SUNDAY_BEFORE });
    expect(await unanswered()).toBe(true);
    await editAnswer({ happenedAt: TUESDAY });
    expect(await unanswered()).toBe(false);
    await editAnswer({ direction: "outgoing" });
    expect(await unanswered()).toBe(true);
    await editAnswer({ direction: "incoming", outcome: "not-reached" });
    expect(await unanswered()).toBe(true);
    await editAnswer({ outcome: "reached", contactPersonIds: [peter.id] });
    expect(await unanswered()).toBe(true);
    await editAnswer({ contactPersonIds: [peter.id, maria.id] });
    expect(await unanswered()).toBe(false);

    // The email itself, moved to after the reply, waits again; made a meeting, it never waits.
    let current = await read(email.id);
    const res = await call("PATCH", `/interactions/${email.id}`, {
      happenedAt: ago(60),
      version: current.version,
    });
    expect(interactionSchema.parse(res.json()).unanswered).toBe(true);
    current = await read(email.id);
    const meeting = await call("PATCH", `/interactions/${email.id}`, {
      kind: "meeting",
      version: current.version,
    });
    expect(interactionSchema.parse(meeting.json()).unanswered).toBe(false);
  });

  describe("marking answered by hand", () => {
    function mark(
      interaction: Interaction,
      markedAnswered: boolean,
    ): Promise<LightMyRequestResponse> {
      return call("PATCH", `/interactions/${interaction.id}`, {
        markedAnswered,
        version: interaction.version,
      });
    }

    it("a User who took part marks it answered and undoes that, each recorded in its History", async () => {
      const { email } = await emailOnMonday();

      const marked = await mark(email, true);
      expect(marked.statusCode).toBe(200);
      const answered = interactionSchema.parse(marked.json());
      expect(answered).toMatchObject({
        unanswered: false,
        markedAnswered: true,
        version: email.version + 1,
      });

      const undone = await mark(answered, false);
      expect(undone.statusCode).toBe(200);
      expect(interactionSchema.parse(undone.json())).toMatchObject({
        unanswered: true,
        markedAnswered: false,
        version: email.version + 2,
      });

      const history = historyPageSchema.parse(
        (await call("GET", `/interactions/${email.id}/history`)).json(),
      );
      expect(
        history.items.map((entry) => ({
          kind: entry.kind,
          author: entry.author?.displayName,
          changes: entry.changes,
        })),
      ).toEqual([
        {
          kind: "edited",
          author: t.ada.displayName,
          changes: [{ field: "markedAnswered", old: "true", new: "false" }],
        },
        {
          kind: "edited",
          author: t.ada.displayName,
          changes: [{ field: "markedAnswered", old: "false", new: "true" }],
        },
        expect.objectContaining({ kind: "created" }),
      ]);
    });

    it("needs the version it was loaded at: 409 if stale", async () => {
      const { email } = await emailOnMonday();
      expect((await mark(email, true)).statusCode).toBe(200);
      const res = await mark(email, false);
      expect(res.statusCode).toBe(409);
      expect(isProblem(problemSchema.parse(res.json()), "stale-version")).toBe(true);
    });

    it("a User who didn't take part gets 403", async () => {
      const { email } = await emailOnMonday();
      await colleague();
      t.cookies = await signIn(t.app, BEN);
      const res = await mark(email, true);
      expect(res.statusCode).toBe(403);
      expect(isProblem(problemSchema.parse(res.json()), "not-a-participant")).toBe(true);
      expect((await read(email.id)).unanswered).toBe(true);
    });

    it("only what can be Unanswered can be marked answered (400)", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const meeting = await logged(globex.id, logBody(maria, { kind: "meeting" }));
      const refused = await mark(meeting, true);
      expect(invalidPaths(refused)).toEqual(["/markedAnswered"]);
      const problem = problemSchema.parse(refused.json());
      expect(isProblem(problem, "invalid-request") ? problem.errors : []).toEqual([
        {
          path: "/markedAnswered",
          message:
            "Only an outgoing email, or an outgoing call that reached nobody, can be Unanswered.",
        },
      ]);

      // Made a meeting in the same edit: checked against what it becomes.
      const email = await logged(globex.id, logBody(maria, { kind: "email" }));
      const res = await call("PATCH", `/interactions/${email.id}`, {
        kind: "meeting",
        markedAnswered: true,
        version: email.version,
      });
      expect(invalidPaths(res)).toEqual(["/markedAnswered"]);
    });

    // The rule is written twice, once in SQL (`unanswered`) and once in TypeScript (the 400): every
    // kind, direction and outcome is either both Unanswered when nobody replied and markable, or
    // neither.
    it("can be marked answered exactly when, with no reply, it is Unanswered", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const facts = interactionKindSchema.options.flatMap((kind) =>
        interactionDirectionSchema.options.flatMap((direction) =>
          interactionOutcomeSchema.options.map((outcome) => ({ kind, direction, outcome })),
        ),
      );
      // All logged at the same moment, so none answers another.
      const seen: string[] = [];
      for (const fact of facts) {
        const interaction = await logged(globex.id, logBody(maria, fact));
        const marked = await mark(interaction, true);
        expect([fact, marked.statusCode === 200]).toEqual([fact, interaction.unanswered]);
        if (interaction.unanswered) seen.push(`${fact.direction} ${fact.kind} ${fact.outcome}`);
      }
      // GLOSSARY.md: an outgoing email, or an outgoing call that did not reach anyone.
      expect(seen.sort()).toEqual([
        "outgoing call not-reached",
        "outgoing email not-reached",
        "outgoing email reached",
      ]);
    });

    it("undoing is allowed whatever the Interaction has become", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const email = await logged(globex.id, logBody(maria, { kind: "email" }));
      const marked = interactionSchema.parse((await mark(email, true)).json());
      const meeting = interactionSchema.parse(
        (
          await call("PATCH", `/interactions/${email.id}`, {
            kind: "meeting",
            version: marked.version,
          })
        ).json(),
      );
      expect(meeting).toMatchObject({ markedAnswered: true, unanswered: false });

      const undone = await mark(meeting, false);
      expect(undone.statusCode).toBe(200);
      expect(interactionSchema.parse(undone.json())).toMatchObject({
        markedAnswered: false,
        unanswered: false,
      });
    });

    it("an email answered by a reply can still be marked, and stays answered when the reply goes", async () => {
      const { globexId, maria, email } = await emailOnMonday();
      const answer = await reply(globexId, maria);
      const marked = interactionSchema.parse((await mark(await read(email.id), true)).json());
      expect(marked).toMatchObject({ unanswered: false, markedAnswered: true });

      await call("PATCH", `/interactions/${answer.id}`, {
        direction: "outgoing",
        version: answer.version,
      });
      expect((await read(email.id)).unanswered).toBe(false);
    });
  });

  describe("the list of Unanswered Interactions", () => {
    it("lists what is Unanswered, oldest first, in pages", async () => {
      const { globexId, maria, email } = await emailOnMonday();
      const lateCall = await logged(globexId, logBody(maria, { outcome: "not-reached" }));
      const earlyCall = await logged(
        globexId,
        logBody(maria, { outcome: "not-reached", happenedAt: SUNDAY_BEFORE }),
      );
      // Never Unanswered, or answered: not listed.
      await logged(globexId, logBody(maria, { kind: "meeting", happenedAt: TUESDAY }));
      const answered = await logged(globexId, logBody(maria, { kind: "email" }));
      await call("PATCH", `/interactions/${answered.id}`, {
        markedAnswered: true,
        version: answered.version,
      });

      const page = await t.list("/interactions/unanswered");
      expect(page.items.map((i) => i.id)).toEqual([earlyCall.id, email.id, lateCall.id]);
      expect(page.total).toBe(3);
      expect(page.items.every((i) => i.unanswered)).toBe(true);

      const second = await t.list("/interactions/unanswered?limit=2&offset=2");
      expect(second.items.map((i) => i.id)).toEqual([lateCall.id]);
      expect(second.total).toBe(3);

      // Answered by Maria on Tuesday: the Sunday call and Monday email are answered, not the later call.
      await reply(globexId, maria);
      expect((await t.list("/interactions/unanswered")).items.map((i) => i.id)).toEqual([
        lateCall.id,
      ]);
    });

    it("filters by a User who took part; 404 if there is no such User", async () => {
      const globex = await createCompany();
      const maria = await createContactPerson(globex.id);
      const ben = await colleague();
      const adas = await logged(globex.id, logBody(maria, { kind: "email" }));
      const bens = await logged(globex.id, logBody(maria, { kind: "email", userIds: [ben.id] }));
      const both = await logged(
        globex.id,
        logBody(maria, { kind: "email", userIds: [t.ada.id, ben.id], happenedAt: ago(30) }),
      );

      const ids = async (path: string): Promise<string[]> =>
        (await t.list(path)).items.map((i) => i.id);
      expect(await ids(`/interactions/unanswered?userId=${t.ada.id}`)).toEqual([adas.id, both.id]);
      expect(await ids(`/interactions/unanswered?userId=${ben.id}`)).toEqual([bens.id, both.id]);
      expect(await ids("/interactions/unanswered")).toHaveLength(3);
      expect(
        (await call("GET", "/interactions/unanswered?userId=00000000-0000-4000-8000-000000000000"))
          .statusCode,
      ).toBe(404);
      expect((await call("GET", "/interactions/unanswered?userId=nope")).statusCode).toBe(400);
    });
  });
});

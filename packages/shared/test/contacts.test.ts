import { describe, expect, it } from "vitest";
import {
  companyCreateSchema,
  companyUpdateSchema,
  contactPersonCreateSchema,
  listQuerySchema,
} from "../src/contacts.ts";

describe("companyCreateSchema", () => {
  it("trims text and turns empty optional fields into null", () => {
    expect(
      companyCreateSchema.parse({ name: "  Acme GmbH ", legalName: "", city: " Berlin " }),
    ).toEqual({ name: "Acme GmbH", legalName: null, city: "Berlin" });
  });

  it("normalises VAT IDs and country codes", () => {
    expect(
      companyCreateSchema.parse({ name: "Acme", vatId: "de 123.456-789", countryCode: "de" }),
    ).toEqual({ name: "Acme", vatId: "DE123456789", countryCode: "DE" });
  });

  it("requires a name", () => {
    expect(companyCreateSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(companyCreateSchema.safeParse({}).success).toBe(false);
  });

  it("only accepts http(s) websites", () => {
    expect(
      companyCreateSchema.safeParse({ name: "A", website: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(companyCreateSchema.safeParse({ name: "A", website: "ftp://acme.de" }).success).toBe(
      false,
    );
    expect(companyCreateSchema.parse({ name: "A", website: "https://acme.de" }).website).toMatch(
      /^https:\/\/acme\.de/,
    );
  });

  it("rejects unknown fields", () => {
    expect(companyCreateSchema.safeParse({ name: "A", id: "x" }).success).toBe(false);
  });

  it("rejects overlong values", () => {
    expect(companyCreateSchema.safeParse({ name: "x".repeat(201) }).success).toBe(false);
  });
});

describe("companyUpdateSchema", () => {
  it("requires the version the client last saw", () => {
    expect(companyUpdateSchema.safeParse({ name: "A" }).success).toBe(false);
    expect(companyUpdateSchema.parse({ name: "A", version: 3 })).toEqual({ name: "A", version: 3 });
  });

  it("does not allow clearing the name", () => {
    expect(companyUpdateSchema.safeParse({ name: null, version: 1 }).success).toBe(false);
  });
});

describe("contactPersonCreateSchema", () => {
  it("lower-cases emails", () => {
    expect(
      contactPersonCreateSchema.parse({
        firstName: "Ada",
        lastName: "Lovelace",
        email: " Ada@Example.COM ",
      }).email,
    ).toBe("ada@example.com");
  });

  it("rejects invalid emails and phone numbers", () => {
    const base = { firstName: "Ada", lastName: "Lovelace" };
    expect(contactPersonCreateSchema.safeParse({ ...base, email: "not-an-email" }).success).toBe(
      false,
    );
    expect(contactPersonCreateSchema.safeParse({ ...base, phone: "<script>" }).success).toBe(false);
    expect(contactPersonCreateSchema.parse({ ...base, phone: "+49 (30) 123-456" }).phone).toBe(
      "+49 (30) 123-456",
    );
  });
});

describe("listQuerySchema", () => {
  it("applies defaults and caps the page size", () => {
    expect(listQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(listQuerySchema.safeParse({ limit: "1000" }).success).toBe(false);
  });
});

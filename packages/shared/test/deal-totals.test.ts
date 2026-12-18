import { describe, expect, it } from "vitest";
import { lineAmount } from "../src/deal-totals.ts";

describe("lineAmount", () => {
  it("rounds price × quantity half up to the minor unit", () => {
    expect(lineAmount(199, "2.5")).toBe(498n);
    expect(lineAmount(100, "1.005")).toBe(101n);
  });

  it("accepts trailing zeros past three decimals, as the database writes them", () => {
    expect(lineAmount(100, "2.500")).toBe(250n);
    expect(lineAmount(100, "2.50000")).toBe(250n);
  });

  it("refuses a quantity with more than three decimals", () => {
    expect(() => lineAmount(100, "2.0001")).toThrow("More than 3 decimals");
  });

  it("refuses a long run of zeros ending in a digit in linear time", () => {
    const quantity = `1.${"0".repeat(100_000)}1`;
    const started = Date.now();
    expect(() => lineAmount(100, quantity)).toThrow("More than 3 decimals");
    expect(Date.now() - started).toBeLessThan(100);
  });
});

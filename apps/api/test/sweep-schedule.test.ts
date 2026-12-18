import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleSweep } from "../src/contracts/sweep.ts";

const HOUR = 60 * 60 * 1000;

/** The server runs the expiry sweep at startup and then hourly (#90). */
describe("scheduling the expiry sweep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs it at once, then every hour until stopped", async () => {
    const sweep = vi.fn(() => Promise.resolve(0));
    const stop = scheduleSweep(sweep, { error: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(sweep).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(sweep).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sweep).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(sweep).toHaveBeenCalledTimes(3);

    stop();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(sweep).toHaveBeenCalledTimes(3);
  });

  it("logs a failed run and keeps running hourly", async () => {
    const failure = new Error("Postgres went away");
    const sweep = vi.fn(() => Promise.reject(failure));
    const log = { error: vi.fn() };
    const stop = scheduleSweep(sweep, log);

    await vi.advanceTimersByTimeAsync(HOUR);

    expect(sweep).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith({ err: failure }, "The expiry sweep failed");
    stop();
  });
});

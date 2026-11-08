import { describe, expect, it } from "vitest";
import { newId, ulid } from "../scripts/lib/ulid.ts";

const ZERO = new Uint8Array(10);
const MAX = new Uint8Array(10).fill(255);

describe("ulid", () => {
  it("encodes the time boundaries", () => {
    expect(ulid(0, ZERO)).toBe("00000000000000000000000000");
    expect(ulid(2 ** 48 - 1, MAX)).toBe("7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
  });

  it("sorts by time", () => {
    const a = ulid(Date.UTC(2026, 10, 5), MAX);
    const b = ulid(Date.UTC(2026, 10, 6), ZERO);
    expect(a < b).toBe(true);
  });

  it("rejects out-of-range time", () => {
    expect(() => ulid(-1)).toThrow(RangeError);
    expect(() => ulid(2 ** 48)).toThrow(RangeError);
  });

  it("produces IDs the schemas accept", () => {
    expect(newId("gl")).toMatch(/^gl_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(newId("ev")).toMatch(/^ev_[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});

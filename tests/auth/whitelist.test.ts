import { describe, it, expect } from "vitest";
import { isWhitelisted } from "../../src/auth/whitelist.js";

const list = [
  { openId: "ou_a", name: "A" },
  { employeeId: "E001", name: "B" },
];

describe("isWhitelisted", () => {
  it("matches openId", () => {
    expect(isWhitelisted(list, { openId: "ou_a" })).toBe(true);
  });
  it("matches employeeId", () => {
    expect(isWhitelisted(list, { employeeId: "E001" })).toBe(true);
  });
  it("rejects unknown", () => {
    expect(isWhitelisted(list, { openId: "ou_x" })).toBe(false);
  });
});

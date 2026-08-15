import { describe, it, expect } from "vitest";
import { buildThreadKey } from "../../src/session/threadKey.js";

describe("buildThreadKey", () => {
  it("uses chat only when no root", () => {
    expect(buildThreadKey("oc_1", null)).toBe("oc_1");
  });
  it("joins chat and root", () => {
    expect(buildThreadKey("oc_1", "om_root")).toBe("oc_1:om_root");
  });
});

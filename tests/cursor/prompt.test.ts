import { describe, it, expect } from "vitest";
import { buildAgentPrompt } from "../../src/cursor/prompt.js";

describe("buildAgentPrompt", () => {
  it("returns user text when system prompt empty", () => {
    expect(buildAgentPrompt("", "查日志")).toBe("查日志");
  });

  it("prepends system prompt", () => {
    const out = buildAgentPrompt("你在本地工作区运行。", "cmdb 做完了吗");
    expect(out).toContain("你在本地工作区运行。");
    expect(out).toContain("用户请求：");
    expect(out).toContain("cmdb 做完了吗");
  });
});

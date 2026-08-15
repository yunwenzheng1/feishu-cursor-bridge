import { describe, it, expect } from "vitest";
import { isNewTask, stripBotMention } from "../../src/session/keywords.js";

describe("keywords", () => {
  it("detects 新任务", () => {
    expect(isNewTask("新任务 修登录", ["新任务", "/new"])).toBe(true);
  });
  it("detects 新任务 with Chinese comma", () => {
    expect(isNewTask("新任务，sit环境改表", ["新任务", "/new"])).toBe(true);
  });
  it("detects /new", () => {
    expect(isNewTask("/new fix bug", ["新任务", "/new"])).toBe(true);
  });
  it("false for normal", () => {
    expect(isNewTask("继续查日志", ["新任务", "/new"])).toBe(false);
  });
  it("false when 新任务 is not a prefix", () => {
    expect(isNewTask("这不是新任务开头", ["新任务", "/new"])).toBe(false);
  });
  it("strips mention placeholders", () => {
    expect(stripBotMention("@_user_1 帮我看下")).toBe("帮我看下");
  });
});

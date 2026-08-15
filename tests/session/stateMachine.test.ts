import { describe, it, expect } from "vitest";
import { reduceSession, WORKSPACE_PROJECT_ID } from "../../src/session/stateMachine.js";
import type { SessionRecord } from "../../src/session/types.js";

const NOW = 1_700_000_000_000;

function base(over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    threadKey: "oc:om",
    chatId: "oc",
    rootMessageId: "om",
    projectId: null,
    agentId: null,
    status: "idle",
    requesterOpenId: null,
    draftPrompt: null,
    updatedAt: NOW - 10_000,
    ...over,
  };
}

const msg = (
  over: Partial<{
    text: string;
    openId: string;
    isNewTask: boolean;
    needsConfirm: boolean;
    matchedKeywords: string[];
  }> = {},
) => ({
  type: "user_message" as const,
  text: "fix bug",
  openId: "ou_a",
  isNewTask: false,
  hasBoundProject: false,
  needsConfirm: false,
  ...over,
});

describe("reduceSession freeform", () => {
  it("rejects user_message while running", () => {
    const { session: s, effects } = reduceSession({
      session: base({ status: "running", agentId: "a1" }),
      now: NOW,
      event: msg({ text: "hello" }),
    });
    expect(s.status).toBe("running");
    expect(s.agentId).toBe("a1");
    expect(effects).toEqual([{ type: "reject", text: "进行中，请稍候" }]);
  });

  it("starts run immediately when no danger", () => {
    const { session: s, effects } = reduceSession({
      session: base(),
      now: NOW,
      event: msg({ text: "查 cmdb 进度" }),
    });
    expect(s.status).toBe("running");
    expect(s.draftPrompt).toBe("查 cmdb 进度");
    expect(s.projectId).toBe(WORKSPACE_PROJECT_ID);
    expect(effects).toEqual([{ type: "start_run", prompt: "查 cmdb 进度", mode: "new" }]);
  });

  it("sends confirm card when needsConfirm", () => {
    const { session: s, effects } = reduceSession({
      session: base(),
      now: NOW,
      event: msg({ text: "发布测试环境", needsConfirm: true, matchedKeywords: ["发布"] }),
    });
    expect(s.status).toBe("await_confirm");
    expect(effects[0]).toMatchObject({
      type: "send_confirm_card",
      prompt: "发布测试环境",
      mode: "new",
      matchedKeywords: ["发布"],
    });
  });

  it("isNewTask clears agent and starts new run", () => {
    const { session: s, effects } = reduceSession({
      session: base({ agentId: "old", status: "idle" }),
      now: NOW,
      event: msg({ text: "新任务 查日志", isNewTask: true }),
    });
    expect(s.agentId).toBeNull();
    expect(effects[0]).toMatchObject({ type: "start_run", mode: "new" });
  });

  it("resume mode when agent exists", () => {
    const { effects } = reduceSession({
      session: base({ agentId: "a1" }),
      now: NOW,
      event: msg({ text: "继续" }),
    });
    expect(effects[0]).toMatchObject({ type: "start_run", mode: "resume" });
  });

  it("appends follow-up to draftPrompt when resuming agent", () => {
    const { session: s, effects } = reduceSession({
      session: base({ agentId: "a1", draftPrompt: "首轮 TID:abc 排查" }),
      now: NOW,
      event: msg({ text: "确认下这个 TID" }),
    });
    expect(s.draftPrompt).toBe("首轮 TID:abc 排查\n---\n确认下这个 TID");
    expect(effects[0]).toMatchObject({
      type: "start_run",
      prompt: "确认下这个 TID",
      mode: "resume",
    });
  });

  it("isNewTask replaces draftPrompt instead of appending", () => {
    const { session: s } = reduceSession({
      session: base({ agentId: "a1", draftPrompt: "旧任务" }),
      now: NOW,
      event: msg({ text: "新任务 查日志", isNewTask: true }),
    });
    expect(s.agentId).toBeNull();
    expect(s.draftPrompt).toBe("新任务 查日志");
  });

  it("empty text asks for task", () => {
    const { session: s, effects } = reduceSession({
      session: base(),
      now: NOW,
      event: msg({ text: "  " }),
    });
    expect(s.status).toBe("await_task");
    expect(effects[0]).toMatchObject({ type: "send_text" });
  });

  it("confirm matching requester goes running", () => {
    const { session: s } = reduceSession({
      session: base({ status: "await_confirm", requesterOpenId: "ou_a" }),
      now: NOW,
      event: { type: "confirm", openId: "ou_a" },
    });
    expect(s.status).toBe("running");
  });

  it("confirm by other is rejected", () => {
    const { session: s, effects } = reduceSession({
      session: base({ status: "await_confirm", requesterOpenId: "ou_a" }),
      now: NOW,
      event: { type: "confirm", openId: "ou_b" },
    });
    expect(s.status).toBe("await_confirm");
    expect(effects[0]).toMatchObject({ type: "reject" });
  });

  it("cancel by requester goes idle with confirmation text", () => {
    const { session: s, effects } = reduceSession({
      session: base({ status: "await_confirm", requesterOpenId: "ou_a" }),
      now: NOW,
      event: { type: "cancel", openId: "ou_a" },
    });
    expect(s.status).toBe("idle");
    expect(effects[0]).toEqual({ type: "send_text", text: "已取消，任务不会执行" });
  });

  it("run_finished keeps agent and goes idle", () => {
    const { session: s } = reduceSession({
      session: base({ status: "running", agentId: "a1", projectId: "workspace" }),
      now: NOW,
      event: { type: "run_finished" },
    });
    expect(s.status).toBe("idle");
    expect(s.agentId).toBe("a1");
  });
});

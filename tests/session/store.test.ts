import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, afterEach } from "vitest";
import { SessionStore } from "../../src/session/store.js";

describe("SessionStore", () => {
  const path = join(tmpdir(), `fcb-${Date.now()}.sqlite`);
  let store: SessionStore;
  afterEach(() => store?.close());

  it("persists session and pending confirm", () => {
    store = new SessionStore(path);
    store.upsertSession({
      threadKey: "oc:om",
      chatId: "oc",
      rootMessageId: "om",
      projectId: "crm",
      agentId: null,
      status: "await_confirm",
      requesterOpenId: "ou_a",
      draftPrompt: "fix bug",
      updatedAt: Date.now(),
    });
    expect(store.getSession("oc:om")?.projectId).toBe("crm");
    store.savePendingConfirm({
      token: "tok1",
      threadKey: "oc:om",
      openId: "ou_a",
      projectId: "crm",
      prompt: "fix bug",
      mode: "new",
      expiresAt: Date.now() - 1,
      createdAt: Date.now() - 1000,
    });
    expect(store.expireConfirms(Date.now())).toBe(1);
    expect(store.getPendingConfirm("tok1")).toBeNull();
  });

  it("insertRunLog preserves started_at on conflict; updateRunLog only touches finished_at/status/summary", () => {
    store = new SessionStore(join(tmpdir(), `fcb-runlog-${Date.now()}.sqlite`));
    const startedAt = 1000;
    store.insertRunLog({
      runId: "run_x",
      agentId: "agent_a",
      threadKey: "oc:om",
      projectId: "crm",
      startedAt,
    });
    // A late insert with a different startedAt must NOT clobber the original.
    store.insertRunLog({
      runId: "run_x",
      agentId: "agent_a",
      threadKey: "oc:om",
      projectId: "crm",
      startedAt: 9999,
      finishedAt: 9999,
      status: "finished",
      summary: "late",
    });
    const row = store.getRunLog("run_x");
    expect(row).not.toBeNull();
    expect(row!.startedAt).toBe(startedAt);
    expect(row!.finishedAt).toBeNull();
    expect(row!.status).toBeNull();

    // updateRunLog fills in the end fields without touching started_at.
    store.updateRunLog("run_x", {
      finishedAt: 5000,
      status: "finished",
      summary: "done",
    });
    const row2 = store.getRunLog("run_x");
    expect(row2!.startedAt).toBe(startedAt);
    expect(row2!.finishedAt).toBe(5000);
  });

  it("deletePendingConfirmsByThread removes all pending confirms for a thread", () => {
    store = new SessionStore(join(tmpdir(), `fcb-del-${Date.now()}.sqlite`));
    const future = Date.now() + 60_000;
    store.savePendingConfirm({
      token: "t1",
      threadKey: "oc:om",
      openId: "ou_a",
      projectId: "crm",
      prompt: "a",
      mode: "new",
      expiresAt: future,
      createdAt: Date.now(),
    });
    store.savePendingConfirm({
      token: "t2",
      threadKey: "oc:om",
      openId: "ou_a",
      projectId: "trade",
      prompt: "b",
      mode: "new",
      expiresAt: future,
      createdAt: Date.now(),
    });
    store.savePendingConfirm({
      token: "t3",
      threadKey: "other:om",
      openId: "ou_a",
      projectId: "crm",
      prompt: "c",
      mode: "new",
      expiresAt: future,
      createdAt: Date.now(),
    });
    const n = store.deletePendingConfirmsByThread("oc:om");
    expect(n).toBe(2);
    expect(store.getPendingConfirm("t1")).toBeNull();
    expect(store.getPendingConfirm("t2")).toBeNull();
    expect(store.getPendingConfirm("t3")).not.toBeNull();
  });
});

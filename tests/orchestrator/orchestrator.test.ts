import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, rmSync } from "node:fs";
import { Orchestrator, type FeishuClientLike, type RunnerLike } from "../../src/orchestrator/orchestrator.js";
import { SessionStore } from "../../src/session/store.js";
import type { AppConfig } from "../../src/config/types.js";
import type { IncomingMessage, CardAction } from "../../src/feishu/types.js";
import type { Milestone } from "../../src/cursor/milestones.js";

function baseConfig(over: Partial<AppConfig> = {}): AppConfig {
  const cwd = join(tmpdir(), `fcb-ws-${Date.now()}`);
  mkdirSync(cwd, { recursive: true });
  return {
    transport: "webhook",
    feishu: { appId: "app", appSecret: "secret", httpPort: 8765 },
    cursor: { apiKey: "k", model: "m", settingSources: ["project", "user"] },
    whitelist: [{ openId: "ou_alice" }, { openId: "ou_bob" }],
    workspace: { cwd },
    confirm: {
      dangerKeywords: ["发布", "drop"],
      rules: [
        {
          id: "db_dml",
          label: "库表数据变更",
          keywords: ["改成", "修改为"],
          patterns: ["\\bupdate\\b", "\\binsert\\b", "\\bdelete\\b"],
        },
        {
          id: "db_ddl",
          label: "表结构变更",
          keywords: ["加一列", "drop"],
          patterns: ["\\balter\\b"],
        },
        {
          id: "shell",
          label: "本机命令",
          keywords: ["powershell", "执行命令", "重启电脑"],
          patterns: ["\\bpowershell\\b"],
        },
      ],
    },
    agent: { systemPrompt: "你在本地工作区运行。" },
    agentBoard: { enabled: false, url: "", apiKey: "", clientId: "" },
    projects: [],
    session: {
      newTaskKeywords: ["新任务", "/new"],
      confirmTimeoutMinutes: 30,
      maxParallelRuns: 3,
      runTimeoutMinutes: 15,
      streamIdleTimeoutMinutes: 5,
    },
    progress: { milestones: ["started", "progress", "files_changed", "finished"] },
    sqlitePath: ":memory:",
    ...over,
  } as AppConfig;
}

function makeFakeFeishu() {
  const replies: { chatId: string; text: string; rootId?: string | null }[] = [];
  const cards: { chatId: string; card: object; rootId?: string | null }[] = [];
  const feishu: FeishuClientLike & { replies: typeof replies; cards: typeof cards } = {
    replies,
    cards,
    replyText: async (chatId, text, rootId) => {
      replies.push({ chatId, text, rootId: rootId ?? null });
    },
    sendCard: async (chatId, card, rootId) => {
      cards.push({ chatId, card, rootId: rootId ?? null });
    },
  };
  return feishu;
}

function makeFakeRunner(opts: { hold?: boolean } = {}) {
  const ms: Milestone[] = [
    { type: "started", agentId: "agent-1", runId: "run-1" },
    { type: "files_changed", files: ["src/a.ts"] },
    { type: "finished", status: "finished", summary: "done" },
  ];
  let releaseRun = () => {};
  const held = new Promise<void>((r) => {
    releaseRun = r;
  });
  const calls: { cwd: string; prompt: string; mode: "new" | "resume"; agentId?: string | null }[] = [];
  const runner: RunnerLike = {
    run: async (o) => {
      calls.push({ cwd: o.cwd, prompt: o.prompt, mode: o.mode, agentId: o.agentId });
      await o.onMilestone(ms[0]);
      if (opts.hold) await held;
      for (let i = 1; i < ms.length; i++) await o.onMilestone(ms[i]);
      return { agentId: "agent-1", runId: "run-1", status: "finished", summary: "done" };
    },
  };
  return { runner, calls, releaseRun };
}

function msg(over: Partial<IncomingMessage>): IncomingMessage {
  return {
    openId: "ou_alice",
    chatId: "oc_chat",
    messageId: "om_" + Math.random().toString(36).slice(2),
    rootId: null,
    text: "",
    mentionBot: false,
    attachments: [],
    ...over,
  };
}

function confirmTokenFrom(card: object): { token: string; threadKey: string } {
  const elements = (card as { elements?: { tag?: string; actions?: { value: { action: string; token: string; threadKey: string } }[] }[] }).elements ?? [];
  const action = elements.find((e) => e.tag === "action");
  const btn = action?.actions?.find((b) => b.value.action === "confirm");
  return { token: btn!.value.token, threadKey: btn!.value.threadKey };
}

describe("Orchestrator freeform", () => {
  let dbPath: string;
  let store: SessionStore;
  let feishu: ReturnType<typeof makeFakeFeishu>;
  let cfg: AppConfig;
  let orch: Orchestrator;

  beforeEach(() => {
    dbPath = join(tmpdir(), `fcb-orch-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    store = new SessionStore(dbPath);
    feishu = makeFakeFeishu();
    cfg = baseConfig();
  });

  afterEach(async () => {
    try {
      await orch?.shutdown();
    } catch {
      /* ignore */
    }
    store?.close();
    try {
      rmSync(dbPath, { force: true });
    } catch {
      /* ignore */
    }
  });

  function makeOrch(runner: RunnerLike, config: AppConfig = cfg) {
    orch = new Orchestrator({ config, store, feishu, runner });
    return orch;
  }

  it("non-whitelist is refused", async () => {
    makeOrch(makeFakeRunner().runner);
    await orch.handleMessage(msg({ openId: "ou_stranger", text: "hi" }));
    expect(feishu.replies[0].text).toContain("抱歉");
    expect(feishu.cards.length).toBe(0);
  });

  it("safe message runs immediately in workspace cwd with system prompt", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "cmdb-deploy MCP 做完了吗" }));
    await orch.awaitInFlight();
    expect(fr.calls.length).toBe(1);
    expect(fr.calls[0].cwd).toBe(cfg.workspace.cwd);
    expect(fr.calls[0].prompt).toContain("你在本地工作区运行。");
    expect(fr.calls[0].prompt).toContain("cmdb-deploy MCP 做完了吗");
    expect(feishu.cards.some((c) => JSON.stringify(c.card).includes("任务完成"))).toBe(true);
    expect(JSON.stringify(feishu.cards.at(-1)?.card)).toContain("done");
  });

  it("top-level group messages do not bind reply root (avoids creating Feishu topics)", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "查一下进度", rootId: null, messageId: "om_toplevel_1" }));
    await orch.awaitInFlight();
    expect(feishu.replies.every((r) => r.rootId == null)).toBe(true);
    expect(feishu.cards.every((c) => c.rootId == null)).toBe(true);
  });

  it("messages already in a topic keep replies in that topic", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(
      msg({ text: "查一下进度", rootId: "om_topic_root", messageId: "om_in_topic" }),
    );
    await orch.awaitInFlight();
    expect(feishu.replies.every((r) => r.rootId === "om_topic_root")).toBe(true);
    expect(feishu.cards.every((c) => c.rootId === "om_topic_root")).toBe(true);
  });

  it("danger keyword sends confirm card and does not run until confirm", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "发布测试环境" }));
    expect(fr.calls.length).toBe(0);
    expect(feishu.cards.length).toBe(1);
    expect(JSON.stringify(feishu.cards[0].card)).toContain("发布");

    const { token, threadKey } = confirmTokenFrom(feishu.cards[0].card);
    await orch.handleCardAction({ openId: "ou_alice", action: "confirm", token, threadKey } satisfies CardAction);
    await orch.awaitInFlight();
    expect(fr.calls.length).toBe(1);
  });

  it("db dml request shows confirm card with 库表数据变更", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "把表 X 的 sku_code 全部改成 Y" }));
    expect(fr.calls.length).toBe(0);
    expect(feishu.cards.length).toBe(1);
    const json = JSON.stringify(feishu.cards[0].card);
    expect(json).toContain("库表数据变更");
    expect(json).toContain("改成");
  });

  it("readonly select does not show confirm card", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "select count(*) from customer_price_standard_baseline" }));
    await orch.awaitInFlight();
    expect(feishu.cards.every((c) => !JSON.stringify(c.card).includes("确认执行任务"))).toBe(true);
    expect(feishu.cards.some((c) => JSON.stringify(c.card).includes("任务完成"))).toBe(true);
    expect(fr.calls.length).toBe(1);
  });

  it("cancel confirm replies 已取消 and second cancel is idempotent", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "帮我重启电脑" }));
    expect(feishu.cards.length).toBe(1);
    const { token, threadKey } = confirmTokenFrom(feishu.cards[0].card);

    await orch.handleCardAction({ openId: "ou_alice", action: "cancel", token, threadKey });
    expect(fr.calls.length).toBe(0);
    expect(feishu.replies.at(-1)?.text).toBe("已取消，任务不会执行");
    expect(store.getSession(threadKey)?.status).toBe("idle");

    await orch.handleCardAction({ openId: "ou_alice", action: "cancel", token, threadKey });
    expect(feishu.replies.at(-1)?.text).toBe("任务已取消，无需再次操作");
    expect(feishu.replies.some((r) => r.text.includes("无取消权限"))).toBe(false);
  });

  it("foreign cancel is rejected", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "帮我重启电脑" }));
    const { token, threadKey } = confirmTokenFrom(feishu.cards[0].card);
    await orch.handleCardAction({ openId: "ou_bob", action: "cancel", token, threadKey });
    expect(fr.calls.length).toBe(0);
    expect(feishu.replies.at(-1)?.text).toContain("无取消权限");
    expect(store.getSession(threadKey)?.status).toBe("await_confirm");
  });

  it("foreign confirm is rejected", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "drop table x" }));
    const { token, threadKey } = confirmTokenFrom(feishu.cards[0].card);
    await orch.handleCardAction({ openId: "ou_bob", action: "confirm", token, threadKey });
    await orch.awaitInFlight();
    expect(fr.calls.length).toBe(0);
    expect(feishu.replies.at(-1)?.text).toContain("无确认权限");
  });

  it("second message while running says 进行中", async () => {
    const fr = makeFakeRunner({ hold: true });
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "查日志" }));
    await new Promise((r) => setImmediate(r));
    await orch.handleMessage(msg({ text: "再查一下" }));
    expect(feishu.replies.at(-1)?.text).toContain("进行中");
    fr.releaseRun();
    await orch.awaitInFlight();
  });

  it("runner failure does not leak secrets", async () => {
    makeOrch({
      run: async () => {
        throw new Error("SDK_INTERNAL_SECRET_token=abc123");
      },
    });
    await orch.handleMessage(msg({ text: "查日志" }));
    await orch.awaitInFlight();
    const texts = feishu.replies.map((r) => r.text);
    expect(texts.some((t) => t.includes("执行失败，请查看本机日志"))).toBe(true);
    expect(texts.some((t) => t.includes("SDK_INTERNAL_SECRET"))).toBe(false);
  });

  it("confirm after prior run resumes with saved agentId", async () => {
    const fr = makeFakeRunner();
    makeOrch(fr.runner);
    await orch.handleMessage(msg({ text: "查一下进度" }));
    await orch.awaitInFlight();
    await orch.handleMessage(msg({ text: "发布测试环境" }));
    const confirmCard = feishu.cards.find((c) => JSON.stringify(c.card).includes("确认执行"))!;
    const { token, threadKey } = confirmTokenFrom(confirmCard.card);
    await orch.handleCardAction({ openId: "ou_alice", action: "confirm", token, threadKey });
    await orch.awaitInFlight();
    expect(fr.calls[1]?.mode).toBe("resume");
    expect(fr.calls[1]?.agentId).toBe("agent-1");
  });

  it("新任务 releases previous agent then starts new", async () => {
    const released: string[] = [];
    const fr = makeFakeRunner();
    makeOrch({
      run: fr.runner.run,
      release: async (id) => {
        released.push(id);
      },
    });
    await orch.handleMessage(msg({ text: "查进度" }));
    await orch.awaitInFlight();
    await orch.handleMessage(msg({ text: "新任务 再查一下" }));
    await orch.awaitInFlight();
    expect(released).toEqual(["agent-1"]);
    expect(fr.calls[1]?.mode).toBe("new");
  });

  it("shutdown calls disposeAll", async () => {
    let disposed = 0;
    makeOrch({
      run: async () => ({ agentId: "a", runId: "r", status: "finished", summary: "ok" }),
      disposeAll: async () => {
        disposed += 1;
      },
    });
    await orch.shutdown();
    expect(disposed).toBe(1);
  });
});

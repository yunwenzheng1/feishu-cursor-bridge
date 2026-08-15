import { describe, it, expect, vi } from "vitest";
import {
  CursorRunner,
  type CursorAgentHandle,
  type CursorRunHandle,
  type CursorRunnerDeps,
} from "../../src/cursor/runner.js";

function makeRun(
  events: unknown[],
  status: string,
  result?: string,
  id = "run-1",
): CursorRunHandle {
  return {
    id,
    stream: async function* () {
      for (const e of events) yield e;
    },
    wait: async () => ({ status, result }),
  };
}

function makeAgent(
  agentId: string,
  run: CursorRunHandle,
  onDispose: () => void,
): CursorAgentHandle {
  return {
    agentId,
    send: async () => run,
    [Symbol.asyncDispose]: async () => onDispose(),
  };
}

const SAMPLE_EVENTS = [
  {
    type: "assistant",
    message: { content: [{ type: "text", text: "Editing file" }] },
  },
  { type: "tool_result", path: "src/a.ts" },
  {
    type: "assistant",
    message: { content: [{ type: "text", text: "Done" }] },
  },
];

describe("CursorRunner mode=new", () => {
  it("emits started -> files_changed -> finished in order", async () => {
    const disposed = vi.fn();
    const run = makeRun(SAMPLE_EVENTS, "finished", "ok");
    const agent = makeAgent("agent-1", run, disposed);

    const createAgent = vi.fn(async () => agent);
    const resumeAgent = vi.fn(async () => agent);
    const deps: CursorRunnerDeps = { createAgent, resumeAgent };

    const runner = new CursorRunner({ apiKey: "k", model: "composer-2.5" }, deps);
    const milestones: string[] = [];
    const result = await runner.run({
      cwd: "/repo",
      prompt: "fix bug",
      mode: "new",
      onMilestone: async (m) => {
        milestones.push(m.type);
      },
    });

    expect(milestones).toEqual(["started", "files_changed", "finished"]);
    expect(createAgent).toHaveBeenCalledWith({
      apiKey: "k",
      model: "composer-2.5",
      cwd: "/repo",
      settingSources: ["project", "user"],
    });
    expect(resumeAgent).not.toHaveBeenCalled();
    expect(result).toEqual({
      agentId: "agent-1",
      runId: "run-1",
      status: "finished",
      summary: "Editing fileDone",
      usage: null,
    });
    expect(disposed).not.toHaveBeenCalled();
    await runner.disposeAll();
    expect(disposed).toHaveBeenCalledTimes(1);
  });

  it("emits progress when tool_call events arrive", async () => {
    const events = [
      { type: "tool_call", name: "cmdb_deploy" },
      { type: "tool_result", name: "cmdb_deploy" },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "ok" }] },
      },
    ];
    const run = makeRun(events, "finished", "ok");
    const agent = makeAgent("agent-1", run, vi.fn());
    const runner = new CursorRunner(
      { apiKey: "k", model: "composer-2.5" },
      { createAgent: async () => agent, resumeAgent: async () => agent },
    );
    const milestones: string[] = [];
    await runner.run({
      cwd: "/repo",
      prompt: "deploy",
      mode: "new",
      onMilestone: async (m) => {
        milestones.push(m.type);
      },
    });
    expect(milestones).toEqual(["started", "progress", "finished"]);
  });

  it("omits files_changed milestone when no files extracted", async () => {
    const events = [
      { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } },
    ];
    const run = makeRun(events, "finished");
    const agent = makeAgent("agent-2", run, () => {});
    const deps: CursorRunnerDeps = {
      createAgent: async () => agent,
      resumeAgent: async () => agent,
    };
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    const milestones: string[] = [];
    await runner.run({
      cwd: "/r",
      prompt: "p",
      mode: "new",
      onMilestone: async (m) => {
        milestones.push(m.type);
      },

    });
    expect(milestones).toEqual(["started", "finished"]);
  });

  it("rethrows errors from createAgent", async () => {
    const deps: CursorRunnerDeps = {
      createAgent: async () => {
        throw new Error("create failed");
      },
      resumeAgent: async () => {
        throw new Error("nope");
      },
    };
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    await expect(
      runner.run({
        cwd: "/r",
        prompt: "p",
        mode: "new",
        onMilestone: async () => {},
      }),
    ).rejects.toThrow("create failed");
  });

  it("rethrows errors from send", async () => {
    const agent: CursorAgentHandle = {
      agentId: "agent-x",
      send: async () => {
        throw new Error("send failed");
      },
    };
    const deps: CursorRunnerDeps = {
      createAgent: async () => agent,
      resumeAgent: async () => agent,
    };
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    await expect(
      runner.run({
        cwd: "/r",
        prompt: "p",
        mode: "new",
        onMilestone: async () => {},
      }),
    ).rejects.toThrow("send failed");
  });

  it("surfaces wait() error.message when assistant summary is empty", async () => {
    const run: CursorRunHandle = {
      id: "run-err",
      stream: async function* () {
        yield { type: "status" };
      },
      wait: async () => ({
        status: "error",
        error: { message: "Authentication error If you are logged in, try logging out and back in." },
      }),
    };
    const agent = makeAgent("agent-err", run, () => {});
    const runner = new CursorRunner(
      { apiKey: "k", model: "m", transientRetryBackoffsMs: [0, 0] },
      { createAgent: async () => agent, resumeAgent: async () => agent },
    );
    const result = await runner.run({
      cwd: "/r",
      prompt: "p",
      mode: "new",
      onMilestone: async () => {},
    });
    expect(result.status).toBe("error");
    expect(result.summary).toMatch(/Cursor 认证\/连接失败|Cursor 网络/);
  });

  it("retries once with a new agent after auth failure", async () => {
    const authRun: CursorRunHandle = {
      id: "run-auth",
      stream: async function* () {
        yield { type: "status" };
      },
      wait: async () => ({
        status: "error",
        error: { message: "Authentication error If you are logged in, try logging out and back in." },
      }),
    };
    const okRun = makeRun(SAMPLE_EVENTS, "finished", "deployed");
    const badAgent = makeAgent("agent-bad", authRun, () => {});
    const goodAgent = makeAgent("agent-good", okRun, () => {});
    const createAgent = vi.fn(async () => goodAgent);
    const resumeAgent = vi.fn(async () => badAgent);
    const runner = new CursorRunner(
      { apiKey: "k", model: "m", transientRetryBackoffsMs: [0, 0] },
      { createAgent, resumeAgent },
    );
    const milestones: { type: string; status?: string; summary?: string }[] = [];
    const result = await runner.run({
      cwd: "/r",
      prompt: "发布",
      mode: "resume",
      agentId: "agent-bad",
      onMilestone: async (m) => {
        milestones.push(m);
      },
    });
    expect(resumeAgent).toHaveBeenCalled();
    expect(createAgent).toHaveBeenCalled();
    expect(result.status).toBe("finished");
    expect(result.agentId).toBe("agent-good");
    expect(milestones.some((m) => m.status === "retrying")).toBe(true);
    expect(milestones.filter((m) => m.type === "started")).toHaveLength(2);
  });

  it("retries after API key exchange fetch failed", async () => {
    const netRun: CursorRunHandle = {
      id: "run-net",
      stream: async function* () {
        yield { type: "status" };
      },
      wait: async () => ({
        status: "error",
        error: {
          message: "[unknown] Failed to connect to API key exchange endpoint: fetch failed",
        },
      }),
    };
    const okRun = makeRun(
      [{ type: "assistant", message: { content: [{ type: "text", text: "醒着" }] } }],
      "finished",
    );
    const badAgent = makeAgent("agent-net", netRun, () => {});
    const goodAgent = makeAgent("agent-ok", okRun, () => {});
    const createAgent = vi
      .fn()
      .mockResolvedValueOnce(badAgent)
      .mockResolvedValueOnce(goodAgent);
    const runner = new CursorRunner(
      { apiKey: "k", model: "m", transientRetryBackoffsMs: [0, 0] },
      { createAgent, resumeAgent: async () => badAgent },
    );
    const milestones: { type: string; status?: string; summary?: string }[] = [];
    const result = await runner.run({
      cwd: "/r",
      prompt: "电脑目前处于睡眠状态吗？",
      mode: "new",
      onMilestone: async (m) => milestones.push(m),
    });
    expect(result.status).toBe("finished");
    expect(result.summary).toMatch(/醒着/);
    expect(milestones.some((m) => m.status === "retrying" && /网络|鉴权/.test(m.summary ?? ""))).toBe(
      true,
    );
  });
});

describe("CursorRunner mode=resume", () => {
  it("calls resumeAgent with agentId and apiKey", async () => {
    const disposed = vi.fn();
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const agent = makeAgent("agent-resume", run, disposed);
    const createAgent = vi.fn(async () => agent);
    const resumeAgent = vi.fn(async () => agent);
    const deps: CursorRunnerDeps = { createAgent, resumeAgent };

    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    const result = await runner.run({
      cwd: "/repo",
      prompt: "more",
      mode: "resume",
      agentId: "agent-resume",
      onMilestone: async () => {},
    });

    expect(resumeAgent).toHaveBeenCalledWith("agent-resume", {
      apiKey: "k",
      model: "m",
      cwd: "/repo",
      settingSources: ["project", "user"],
    });
    expect(createAgent).not.toHaveBeenCalled();
    expect(result.agentId).toBe("agent-resume");
    expect(disposed).not.toHaveBeenCalled();
    await runner.disposeAll();
    expect(disposed).toHaveBeenCalledTimes(1);
  });

  it("reuses cached agent on second resume without calling resumeAgent", async () => {
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const agent = makeAgent("agent-cache", run, () => {});
    const createAgent = vi.fn(async () => agent);
    const resumeAgent = vi.fn(async () => agent);
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, { createAgent, resumeAgent });

    await runner.run({
      cwd: "/repo",
      prompt: "first",
      mode: "new",
      onMilestone: async () => {},
    });
    resumeAgent.mockClear();
    createAgent.mockClear();

    await runner.run({
      cwd: "/repo",
      prompt: "follow-up",
      mode: "resume",
      agentId: "agent-cache",
      onMilestone: async () => {},
    });
    expect(resumeAgent).not.toHaveBeenCalled();
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("falls back to create when resumeAgent throws AgentNotFound", async () => {
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const created = makeAgent("agent-new", run, () => {});
    const createAgent = vi.fn(async () => created);
    const resumeAgent = vi.fn(async () => {
      throw new Error("AgentNotFoundError: Agent agent-old not found");
    });
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, { createAgent, resumeAgent });

    const result = await runner.run({
      cwd: "/repo",
      prompt: "发布 trade-contract",
      mode: "resume",
      agentId: "agent-old",
      onMilestone: async () => {},
    });
    expect(resumeAgent).toHaveBeenCalled();
    expect(createAgent).toHaveBeenCalled();
    expect(result.agentId).toBe("agent-new");
  });

  it("falls back to create when resume requested without agentId", async () => {
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const agent = makeAgent("agent-fb", run, () => {});
    const createAgent = vi.fn(async () => agent);
    const resumeAgent = vi.fn(async () => agent);
    const deps: CursorRunnerDeps = { createAgent, resumeAgent };

    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    await runner.run({
      cwd: "/r",
      prompt: "p",
      mode: "resume",
      agentId: null,
      onMilestone: async () => {},
    });
    expect(createAgent).toHaveBeenCalled();
    expect(resumeAgent).not.toHaveBeenCalled();
  });
});

describe("CursorRunner settingSources", () => {
  it("passes project+user by default so ~/.cursor/mcp.json can load", async () => {
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const agent = makeAgent("agent-mcp", run, () => {});
    const createAgent = vi.fn(async () => agent);
    const resumeAgent = vi.fn(async () => agent);
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, { createAgent, resumeAgent });
    await runner.run({
      cwd: "/repo",
      prompt: "发布",
      mode: "new",
      onMilestone: async () => {},
    });
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ settingSources: ["project", "user"] }),
    );
  });

  it("passes the same settingSources on resume", async () => {
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const agent = makeAgent("agent-r", run, () => {});
    const createAgent = vi.fn(async () => agent);
    const resumeAgent = vi.fn(async () => agent);
    const runner = new CursorRunner(
      { apiKey: "k", model: "m", settingSources: ["user"] },
      { createAgent, resumeAgent },
    );
    await runner.run({
      cwd: "/repo",
      prompt: "继续",
      mode: "resume",
      agentId: "agent-r",
      onMilestone: async () => {},
    });
    expect(resumeAgent).toHaveBeenCalledWith(
      "agent-r",
      expect.objectContaining({
        apiKey: "k",
        model: "m",
        cwd: "/repo",
        settingSources: ["user"],
      }),
    );
  });
});

describe("CursorRunner timeouts", () => {
  it("cancels and finishes when stream never yields (idle timeout)", async () => {
    let cancelResolve!: () => void;
    const cancelGate = new Promise<void>((r) => {
      cancelResolve = r;
    });
    const cancel = vi.fn(async () => {
      cancelResolve();
    });
    const run: CursorRunHandle = {
      id: "run-idle",
      stream: async function* () {
        // Hang until cancelled unblocks (simulate SDK ending stream after cancel).
        await cancelGate;
      },
      wait: async () => ({ status: "cancelled" }),
      cancel,
    };
    const agent = makeAgent("agent-idle", run, () => {});
    const runner = new CursorRunner(
      { apiKey: "k", model: "m", streamIdleTimeoutMs: 30, runTimeoutMs: 60_000 },
      { createAgent: async () => agent, resumeAgent: async () => agent },
    );
    const milestones: string[] = [];
    const result = await runner.run({
      cwd: "/r",
      prompt: "p",
      mode: "new",
      onMilestone: async (m) => {
        milestones.push(m.type);
      },
    });
    expect(cancel).toHaveBeenCalled();
    expect(result.status).toBe("cancelled");
    expect(result.summary).toMatch(/无进度事件/);
    expect(milestones).toEqual(["started", "finished"]);
  });

  it("cancels when total run timeout fires even if events keep arriving slowly", async () => {
    const cancel = vi.fn(async () => {});
    const run: CursorRunHandle = {
      id: "run-total",
      stream: async function* () {
        // Keep emitting forever until the race loses to run timeout.
        for (;;) {
          yield { type: "assistant", message: { content: [{ type: "text", text: "." }] } };
          await new Promise((r) => setTimeout(r, 20));
        }
      },
      wait: async () => ({ status: "cancelled" }),
      cancel,
    };
    const agent = makeAgent("agent-total", run, () => {});
    const runner = new CursorRunner(
      { apiKey: "k", model: "m", streamIdleTimeoutMs: 60_000, runTimeoutMs: 80 },
      { createAgent: async () => agent, resumeAgent: async () => agent },
    );
    const result = await runner.run({
      cwd: "/r",
      prompt: "p",
      mode: "new",
      onMilestone: async () => {},
    });
    expect(cancel).toHaveBeenCalled();
    expect(result.status).toBe("cancelled");
    expect(result.summary).toMatch(/整次任务超过/);
  });
});

describe("CursorRunner disposal", () => {
  it("keeps agent after wait throws so follow-up can resume; disposeAll releases it", async () => {
    const disposed = vi.fn();
    const run: CursorRunHandle = {
      id: "run-throw",
      stream: async function* () {},
      wait: async () => {
        throw new Error("wait boom");
      },
    };
    const agent = makeAgent("agent-t", run, disposed);
    const deps: CursorRunnerDeps = {
      createAgent: async () => agent,
      resumeAgent: async () => agent,
    };
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    await expect(
      runner.run({
        cwd: "/r",
        prompt: "p",
        mode: "new",
        onMilestone: async () => {},
      }),
    ).rejects.toThrow("wait boom");
    expect(disposed).not.toHaveBeenCalled();
    await runner.disposeAll();
    expect(disposed).toHaveBeenCalledTimes(1);
  });

  it("does not error when agent has no asyncDispose", async () => {
    const run = makeRun(SAMPLE_EVENTS, "finished");
    const agent: CursorAgentHandle = {
      agentId: "agent-nodispose",
      send: async () => run,
    };
    const deps: CursorRunnerDeps = {
      createAgent: async () => agent,
      resumeAgent: async () => agent,
    };
    const runner = new CursorRunner({ apiKey: "k", model: "m" }, deps);
    const result = await runner.run({
      cwd: "/r",
      prompt: "p",
      mode: "new",
      onMilestone: async () => {},
    });
    expect(result.status).toBe("finished");
  });
});

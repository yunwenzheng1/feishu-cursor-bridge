import { Agent } from "@cursor/sdk";
import { createLogger } from "../logging.js";
import {
  extractFilesFromEvents,
  summarizeAssistantText,
  type Milestone,
} from "./milestones.js";
import { extractUsageFromEvents } from "../usage/extractUsage.js";
import type { RunTokenUsage } from "../usage/types.js";

const log = createLogger("cursor-runner");

export class RunTimeoutError extends Error {
  readonly kind: "run" | "stream_idle";
  readonly timeoutMs: number;

  constructor(kind: "run" | "stream_idle", timeoutMs: number) {
    super(
      kind === "stream_idle"
        ? `run stream idle for ${timeoutMs}ms (no events)`
        : `run timed out after ${timeoutMs}ms`,
    );
    this.name = "RunTimeoutError";
    this.kind = kind;
    this.timeoutMs = timeoutMs;
  }
}

export type CursorRunHandle = {
  id: string;
  stream: () => AsyncIterable<unknown>;
  wait: () => Promise<{
    status: string;
    result?: string;
    error?: { message?: string; code?: string };
  }>;
  cancel?: () => Promise<void>;
};

export type CursorAgentHandle = {
  agentId: string;
  send: (prompt: string) => Promise<CursorRunHandle>;
  [Symbol.asyncDispose]?: () => Promise<void>;
};

export type CursorRunnerDeps = {
  createAgent: (opts: {
    apiKey: string;
    model: string;
    cwd: string;
    settingSources: Array<"project" | "user" | "team" | "mdm" | "plugins" | "all">;
  }) => Promise<CursorAgentHandle>;
  resumeAgent: (
    agentId: string,
    opts: {
      apiKey: string;
      model: string;
      cwd: string;
      settingSources: Array<"project" | "user" | "team" | "mdm" | "plugins" | "all">;
    },
  ) => Promise<CursorAgentHandle>;
};

export type CursorRunnerConfig = {
  apiKey: string;
  model: string;
  /**
   * Ambient settings layers for local Agent.create/resume.
   * Must include "user" to load ~/.cursor/mcp.json (e.g. cmdb-deploy).
   * "project" alone only loads workspace .cursor/mcp.json — which this repo lacks.
   */
  settingSources?: Array<"project" | "user" | "team" | "mdm" | "plugins" | "all">;
  /** Hard cap for an entire run (default 15 min). Safety net only. */
  runTimeoutMs?: number;
  /** Cancel if no stream event arrives for this long (default 5 min). Safety net only. */
  streamIdleTimeoutMs?: number;
  /**
   * Backoff schedule for transient Cursor auth/network failures.
   * Length = max attempts. Default: immediate, then 2s, then 5s.
   */
  transientRetryBackoffsMs?: number[];
};

export type CursorRunResult = {
  agentId: string;
  runId: string;
  status: string;
  summary: string;
  /** Aggregated from stream usage / turn-ended events when present. */
  usage?: import("../usage/types.js").RunTokenUsage | null;
};

const DEFAULT_RUN_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_TRANSIENT_RETRY_BACKOFFS_MS = [0, 2_000, 5_000];
const DEFAULT_SETTING_SOURCES: NonNullable<CursorRunnerConfig["settingSources"]> = [
  "project",
  "user",
];

/** Cursor failures that are usually transient and worth auto-retrying. */
export function isCursorTransientFailure(status: string, text: string): boolean {
  if (status !== "error" && status !== "retrying") return false;
  return (
    /authentication\s*error|not logged in|invalid api key|\b401\b|unauthorized/i.test(text) ||
    /api key exchange|fetch failed|networkerror|econnreset|econnrefused|etimedout|enotfound|socket hang up|service unavailable|\b503\b|\b504\b/i.test(
      text,
    )
  );
}

/** @deprecated use isCursorTransientFailure — kept for callers that only care about auth wording */
export function isCursorAuthFailure(status: string, text: string): boolean {
  return isCursorTransientFailure(status, text);
}

export function formatTransientFailureSummary(raw: string): string {
  const t = raw.trim();
  if (/api key exchange|fetch failed|econnreset|econnrefused|etimedout|enotfound|socket hang up/i.test(t)) {
    return (
      "Cursor 网络/鉴权通道暂时不可用（连不上 API key 交换服务）。" +
      " bridge 已自动重试仍失败；请检查本机网络后发「新任务」再试。" +
      (t ? ` 原始错误：${t}` : "")
    );
  }
  const detail = t.replace(/^Authentication error\s*/i, "").replace(/^\[unknown\]\s*/i, "").trim();
  return (
    "Cursor 认证/连接失败" +
    (detail ? `：${detail}` : "。") +
    " 请检查本机 CURSOR_API_KEY 与网络，或在 Cursor 重新登录后发「新任务」再试。"
  );
}

/** @deprecated use formatTransientFailureSummary */
export function formatAuthFailureSummary(raw: string): string {
  return formatTransientFailureSummary(raw);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export const defaultDeps: CursorRunnerDeps = {
  createAgent: async ({ apiKey, model, cwd, settingSources }) => {
    const agent = await Agent.create({
      apiKey,
      model: { id: model },
      local: { cwd, settingSources },
    });
    return {
      agentId: agent.agentId,
      // Always pass model on send — local SDK requires it; resume leaves agent.model unset.
      // force:true expires any wedged active run left by a crashed/previous process.
      send: (prompt: string) =>
        agent.send(prompt, {
          model: { id: model },
          local: { force: true },
        }) as Promise<CursorRunHandle>,
      [Symbol.asyncDispose]: () => agent[Symbol.asyncDispose](),
    };
  },
  resumeAgent: async (agentId, { apiKey, model, cwd, settingSources }) => {
    // Resume must re-attach cwd + settingSources; otherwise user MCP (cmdb-deploy)
    // is missing again and the agent falls back to thrashing/shell.
    const agent = await Agent.resume(agentId, {
      apiKey,
      model: { id: model },
      local: { cwd, settingSources },
    });
    return {
      agentId: agent.agentId,
      send: (prompt: string) =>
        agent.send(prompt, {
          model: { id: model },
          local: { force: true },
        }) as Promise<CursorRunHandle>,
      [Symbol.asyncDispose]: () => agent[Symbol.asyncDispose](),
    };
  },
};

function eventType(ev: unknown): string {
  if (ev && typeof ev === "object" && "type" in ev) {
    const t = (ev as { type: unknown }).type;
    return typeof t === "string" ? t : "unknown";
  }
  return "unknown";
}

const PROGRESS_THROTTLE_MS = 45_000;

function shouldEmitProgress(ev: unknown): boolean {
  const t = eventType(ev);
  // Heartbeat on tool/thinking starts — not on results (avoids noisy double pings).
  if (t === "thinking" || t === "tool_call" || t === "tool_call_started" || t === "tool_use") {
    return true;
  }
  if (!t.includes("tool")) return false;
  return !/result|completed|end|finish/i.test(t);
}

async function consumeStreamWithTimeouts(
  run: CursorRunHandle,
  opts: { runTimeoutMs: number; streamIdleTimeoutMs: number },
  onEvent?: (ev: unknown) => void | Promise<void>,
): Promise<unknown[]> {
  const events: unknown[] = [];
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let runTimer: ReturnType<typeof setTimeout> | null = null;
  let rejectIdle: ((err: Error) => void) | null = null;
  let rejectRun: ((err: Error) => void) | null = null;
  let settled = false;

  const clearTimers = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (runTimer) clearTimeout(runTimer);
    idleTimer = null;
    runTimer = null;
  };

  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!settled) {
        rejectIdle?.(new RunTimeoutError("stream_idle", opts.streamIdleTimeoutMs));
      }
    }, opts.streamIdleTimeoutMs);
  };

  const idlePromise = new Promise<never>((_, reject) => {
    rejectIdle = reject;
  });
  const runPromise = new Promise<never>((_, reject) => {
    rejectRun = reject;
    runTimer = setTimeout(() => {
      if (!settled) {
        reject(new RunTimeoutError("run", opts.runTimeoutMs));
      }
    }, opts.runTimeoutMs);
  });

  resetIdle();

  const consume = (async () => {
    for await (const ev of run.stream()) {
      resetIdle();
      events.push(ev);
      log.info("stream event", { runId: run.id, type: eventType(ev), n: events.length });
      await onEvent?.(ev);
    }
    return events;
  })();

  try {
    const result = await Promise.race([consume, idlePromise, runPromise]);
    settled = true;
    return result;
  } catch (err) {
    settled = true;
    if (err instanceof RunTimeoutError) {
      log.warn("cancelling hung run", {
        runId: run.id,
        kind: err.kind,
        timeoutMs: err.timeoutMs,
        eventsSeen: events.length,
        lastType: events.length ? eventType(events[events.length - 1]) : null,
      });
      if (typeof run.cancel === "function") {
        await run.cancel().catch((cancelErr) => {
          log.warn("run.cancel failed", { runId: run.id, err: String(cancelErr) });
        });
      }
      // Let cancel unwind the iterator briefly; ignore if it stays stuck.
      await Promise.race([
        consume.then(() => undefined).catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, 2_000)),
      ]);
    }
    throw err;
  } finally {
    clearTimers();
    // Silence unhandled rejection from the losing race promises.
    void rejectIdle;
    void rejectRun;
  }
}

export class CursorRunner {
  private readonly live = new Map<string, CursorAgentHandle>();
  private readonly runTimeoutMs: number;
  private readonly streamIdleTimeoutMs: number;
  private readonly settingSources: NonNullable<CursorRunnerConfig["settingSources"]>;
  private readonly transientRetryBackoffsMs: number[];

  constructor(
    private cfg: CursorRunnerConfig,
    private deps: CursorRunnerDeps = defaultDeps,
  ) {
    this.runTimeoutMs = cfg.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.streamIdleTimeoutMs = cfg.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    this.settingSources = cfg.settingSources ?? DEFAULT_SETTING_SOURCES;
    this.transientRetryBackoffsMs =
      cfg.transientRetryBackoffsMs ?? DEFAULT_TRANSIENT_RETRY_BACKOFFS_MS;
  }

  async run(opts: {
    cwd: string;
    prompt: string;
    mode: "new" | "resume";
    agentId?: string | null;
    onMilestone: (m: Milestone) => Promise<void>;
    runTimeoutMs?: number;
    streamIdleTimeoutMs?: number;
  }): Promise<CursorRunResult> {
    // Attempt 1 may resume; later attempts always create a fresh agent after
    // backoff — covers auth blips and "API key exchange endpoint: fetch failed".
    const backoffsMs = this.transientRetryBackoffsMs;
    let last: (CursorRunResult & { transientFailure?: boolean }) | null = null;

    for (let attempt = 0; attempt < backoffsMs.length; attempt++) {
      const pendingRetry = attempt < backoffsMs.length - 1;
      if (attempt > 0) {
        const waitMs = backoffsMs[attempt]!;
        log.warn("cursor transient failure — retrying with fresh agent", {
          attempt: attempt + 1,
          waitMs,
          prevAgentId: last?.agentId,
          prevRunId: last?.runId,
          prevSummary: last?.summary?.slice(0, 160),
        });
        if (last?.agentId) await this.release(last.agentId).catch(() => {});
        if (waitMs > 0) await sleep(waitMs);
      }

      const mode = attempt === 0 ? opts.mode : "new";
      const agentId = attempt === 0 ? opts.agentId : null;
      last = await this.runOnce({ ...opts, mode, agentId }, { pendingRetry });
      if (!last.transientFailure) {
        return {
          agentId: last.agentId,
          runId: last.runId,
          status: last.status,
          summary: last.summary,
          usage: last.usage ?? null,
        };
      }
    }

    return {
      agentId: last!.agentId,
      runId: last!.runId,
      status: last!.status,
      summary: last!.summary,
      usage: last!.usage ?? null,
    };
  }

  private async runOnce(
    opts: {
      cwd: string;
      prompt: string;
      mode: "new" | "resume";
      agentId?: string | null;
      onMilestone: (m: Milestone) => Promise<void>;
      runTimeoutMs?: number;
      streamIdleTimeoutMs?: number;
    },
    control: { pendingRetry: boolean },
  ): Promise<CursorRunResult & { transientFailure?: boolean }> {
    const { prompt, onMilestone } = opts;

    let agent: CursorAgentHandle;
    let run: CursorRunHandle;
    try {
      agent = await this.acquire(opts);
      run = await agent.send(prompt);
    } catch (err) {
      const summary = String(err);
      if (isCursorTransientFailure("error", summary) && control.pendingRetry) {
        const fakeId = "run-bootstrap-" + Date.now();
        await onMilestone({
          type: "started",
          agentId: opts.agentId ?? "agent-unknown",
          runId: fakeId,
        });
        await onMilestone({
          type: "finished",
          status: "retrying",
          summary: "Cursor 连接/鉴权暂时失败，正在自动重试…",
        });
        return {
          agentId: opts.agentId ?? "agent-unknown",
          runId: fakeId,
          status: "error",
          summary,
          transientFailure: true,
        };
      }
      throw err;
    }

    await onMilestone({
      type: "started",
      agentId: agent.agentId,
      runId: run.id,
    });

    const runTimeoutMs = opts.runTimeoutMs ?? this.runTimeoutMs;
    const streamIdleTimeoutMs = opts.streamIdleTimeoutMs ?? this.streamIdleTimeoutMs;

    let events: unknown[];
    let lastProgressAt = 0;
    let progressCount = 0;
    try {
      events = await consumeStreamWithTimeouts(
        run,
        { runTimeoutMs, streamIdleTimeoutMs },
        async (ev) => {
          if (!shouldEmitProgress(ev)) return;
          const now = Date.now();
          if (progressCount > 0 && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
          lastProgressAt = now;
          progressCount += 1;
          const text =
            progressCount === 1
              ? "进行中：正在执行工具…"
              : "进行中：仍在处理，请稍候…";
          await onMilestone({ type: "progress", text });
        },
      );
    } catch (err) {
      if (err instanceof RunTimeoutError) {
        const summary =
          err.kind === "stream_idle"
            ? `超时：超过 ${Math.round(err.timeoutMs / 1000)}s 无进度事件，已取消`
            : `超时：整次任务超过 ${Math.round(err.timeoutMs / 1000)}s，已取消`;
        await onMilestone({ type: "finished", status: "cancelled", summary });
        this.live.set(agent.agentId, agent);
        return {
          agentId: agent.agentId,
          runId: run.id,
          status: "cancelled",
          summary,
        };
      }
      // Stream transport blips — treat as transient when possible.
      const summary = String(err);
      if (isCursorTransientFailure("error", summary) && control.pendingRetry) {
        await onMilestone({
          type: "finished",
          status: "retrying",
          summary: "Cursor 连接中断，正在自动重试…",
        });
        this.live.set(agent.agentId, agent);
        return {
          agentId: agent.agentId,
          runId: run.id,
          status: "error",
          summary,
          transientFailure: true,
        };
      }
      throw err;
    }

    const files = extractFilesFromEvents(events);
    if (files.length > 0) {
      await onMilestone({ type: "files_changed", files });
    }

    const result = await run.wait();
    let summary = summarizeAssistantText(events);
    if (!summary.trim()) {
      summary =
        result.error?.message?.trim() ||
        result.result?.trim() ||
        result.status;
    }

    const transientFailure = isCursorTransientFailure(result.status, summary);
    if (transientFailure && control.pendingRetry) {
      await onMilestone({
        type: "finished",
        status: "retrying",
        summary: /api key exchange|fetch failed|network|econn|etimedout/i.test(summary)
          ? "Cursor 网络/鉴权通道暂时不可用，正在自动重试…"
          : "Cursor 认证失败，正在自动用新会话重试…",
      });
      this.live.set(agent.agentId, agent);
      return {
        agentId: agent.agentId,
        runId: run.id,
        status: "error",
        summary,
        transientFailure: true,
      };
    }

    if (transientFailure) {
      summary = formatTransientFailureSummary(summary);
    }

    const usage: RunTokenUsage | null = extractUsageFromEvents(events, this.cfg.model);

    await onMilestone({ type: "finished", status: result.status, summary });
    this.live.set(agent.agentId, agent);

    return {
      agentId: agent.agentId,
      runId: run.id,
      status: result.status,
      summary,
      usage,
      transientFailure,
    };
  }

  async release(agentId: string): Promise<void> {
    const agent = this.live.get(agentId);
    if (!agent) return;
    this.live.delete(agentId);
    const dispose = agent[Symbol.asyncDispose];
    if (dispose) await dispose.call(agent);
  }

  async disposeAll(): Promise<void> {
    const ids = [...this.live.keys()];
    for (const id of ids) await this.release(id);
  }

  private async acquire(opts: {
    cwd: string;
    mode: "new" | "resume";
    agentId?: string | null;
  }): Promise<CursorAgentHandle> {
    const localOpts = {
      apiKey: this.cfg.apiKey,
      model: this.cfg.model,
      cwd: opts.cwd,
      settingSources: this.settingSources,
    };

    if (opts.mode === "resume" && opts.agentId) {
      const cached = this.live.get(opts.agentId);
      if (cached) return cached;
      try {
        const resumed = await this.deps.resumeAgent(opts.agentId, {
          apiKey: localOpts.apiKey,
          model: localOpts.model,
          cwd: localOpts.cwd,
          settingSources: localOpts.settingSources,
        });
        this.live.set(resumed.agentId, resumed);
        return resumed;
      } catch {
        const created = await this.deps.createAgent(localOpts);
        this.live.set(created.agentId, created);
        return created;
      }
    }

    const created = await this.deps.createAgent(localOpts);
    this.live.set(created.agentId, created);
    return created;
  }
}

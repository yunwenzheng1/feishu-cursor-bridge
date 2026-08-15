import { createLogger } from "../logging.js";
import type { RunTokenUsage, UsageDayReport, UsageReportPayload } from "./types.js";
import { sourceForModel } from "./extractUsage.js";

const log = createLogger("usage.agentBoard");

export type AgentBoardUsageConfig = {
  enabled: boolean;
  url: string;
  apiKey: string;
  clientId: string;
};

export type AgentBoardUsageReporter = {
  /** Report one Feishu-bridge run; `day` should already include today's cumulative totals. */
  reportRunUsage(opts: {
    usage: RunTokenUsage;
    runId: string;
    day: UsageDayReport;
  }): Promise<void>;
};

export function createAgentBoardUsageReporter(
  cfg: AgentBoardUsageConfig,
  fetchImpl: typeof fetch = fetch,
): AgentBoardUsageReporter | null {
  if (!cfg.enabled) return null;
  if (!cfg.url?.trim() || !cfg.apiKey?.trim() || !cfg.clientId?.trim()) {
    log.warn("agentBoard usage reporter disabled: missing url/apiKey/clientId");
    return null;
  }
  const base = cfg.url.replace(/\/$/, "");

  return {
    async reportRunUsage({ usage, runId, day }) {
      const source = sourceForModel(usage.model);
      // Ensure models values are plain numbers (never nested objects).
      const models: Record<string, number> = {};
      for (const [k, v] of Object.entries(day.models ?? {})) {
        models[k] = typeof v === "number" ? v : 0;
      }
      const safeDay: UsageDayReport = {
        ...day,
        models,
      };
      const payload: UsageReportPayload = {
        reports: [{ source, days: [safeDay] }],
        snapshot: {
          today_cost: safeDay.cost_usd,
          today_messages: safeDay.messages,
          today_tokens:
            safeDay.input_tokens +
            safeDay.output_tokens +
            safeDay.cache_read_tokens +
            safeDay.cache_creation_tokens,
          session_tokens: usage.totalTokens,
        },
      };

      const res = await fetchImpl(`${base}/api/usage/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
          "X-Client-ID": cfg.clientId,
        },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        /* keep raw */
      }
      if (!res.ok) {
        log.warn("usage report failed", {
          runId,
          status: res.status,
          body: typeof body === "string" ? body.slice(0, 400) : body,
        });
        return;
      }
      log.info("usage reported", {
        runId,
        source,
        model: usage.model,
        runTokens: usage.totalTokens,
        dayMessages: safeDay.messages,
        dayTokens:
          safeDay.input_tokens +
          safeDay.output_tokens +
          safeDay.cache_read_tokens +
          safeDay.cache_creation_tokens,
        written: (body as { written?: number })?.written,
      });
    },
  };
}

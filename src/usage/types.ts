/** Aggregated token usage for one Cursor run (from stream events). */
export type RunTokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** input + output + cache_read + cache_write (reasoning is subset of output). */
  totalTokens: number;
  model: string;
};

export type UsageDayReport = {
  date: string; // YYYY-MM-DD (Asia/Shanghai)
  cost_usd: number;
  messages: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  /** Model name -> cost_usd number only (budget page crashes on nested objects). */
  models?: Record<string, number>;
};

export type UsageReportPayload = {
  reports: Array<{
    source: "claude" | "codex";
    days: UsageDayReport[];
  }>;
  snapshot?: {
    today_cost?: number;
    today_messages?: number;
    today_tokens?: number;
    session_cost?: number;
    session_messages?: number;
    session_tokens?: number;
  };
};

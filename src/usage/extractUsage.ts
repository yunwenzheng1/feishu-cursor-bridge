import type { RunTokenUsage } from "./types.js";

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function pickUsageBlob(rec: Record<string, unknown>): Record<string, unknown> | null {
  const nested = asRecord(rec.usage) ?? asRecord(rec.tokenUsage) ?? asRecord(rec.tokens);
  if (nested) return nested;
  if (
    "inputTokens" in rec ||
    "outputTokens" in rec ||
    "input_tokens" in rec ||
    "output_tokens" in rec
  ) {
    return rec;
  }
  return null;
}

function readModel(rec: Record<string, unknown>, fallback: string): string {
  for (const key of ["model", "modelId", "model_id", "modelIntent", "model_intent"]) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
    const nested = asRecord(v);
    if (nested) {
      const id = nested.id ?? nested.name;
      if (typeof id === "string" && id.trim()) return id.trim();
    }
  }
  return fallback;
}

/**
 * Sum token usage from Cursor SDK stream events (`usage`, `turn-ended`, …).
 */
export function extractUsageFromEvents(
  events: unknown[],
  modelFallback: string,
): RunTokenUsage | null {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let model = modelFallback;
  let hits = 0;

  for (const ev of events) {
    const rec = asRecord(ev);
    if (!rec) continue;
    const type = typeof rec.type === "string" ? rec.type : "";
    if (type && type !== "usage" && type !== "turn-ended" && type !== "turn_ended") {
      // Still allow blobs that carry usage without a known type.
      if (!pickUsageBlob(rec)) continue;
    }
    const blob = pickUsageBlob(rec);
    if (!blob) continue;

    const inp = num(blob.inputTokens ?? blob.input_tokens);
    const out = num(blob.outputTokens ?? blob.output_tokens);
    const cacheR = num(blob.cacheReadTokens ?? blob.cache_read_tokens);
    const cacheW = num(
      blob.cacheWriteTokens ?? blob.cache_write_tokens ?? blob.cacheCreationTokens ?? blob.cache_creation_tokens,
    );
    if (inp === 0 && out === 0 && cacheR === 0 && cacheW === 0) continue;

    inputTokens += inp;
    outputTokens += out;
    cacheReadTokens += cacheR;
    cacheWriteTokens += cacheW;
    model = readModel(rec, readModel(blob, model));
    hits += 1;
  }

  if (hits === 0) return null;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    model,
  };
}

/** Agent Board only persists source=claude|codex. */
export function sourceForModel(model: string): "claude" | "codex" {
  const n = (model || "").toLowerCase();
  if (
    n.startsWith("gpt") ||
    n.startsWith("o1") ||
    n.startsWith("o3") ||
    n.startsWith("o4") ||
    n.includes("codex") ||
    n.includes("chatgpt") ||
    n.includes("openai")
  ) {
    return "codex";
  }
  return "claude";
}

/** YYYY-MM-DD in Asia/Shanghai. */
export function shanghaiDateString(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

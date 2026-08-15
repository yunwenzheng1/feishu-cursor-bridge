import type Database from "better-sqlite3";
import type { RunTokenUsage } from "./types.js";
import { shanghaiDateString, sourceForModel } from "./extractUsage.js";
import type { UsageDayReport } from "./types.js";

type UsageDayRow = {
  date: string;
  source: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  messages: number;
  cost_usd: number;
  models_json: string;
};

/**
 * Accumulate Feishu-bridge run usage per calendar day so Agent Board day upserts
 * do not wipe earlier runs from the same day.
 */
export class UsageDayStore {
  constructor(private db: Database.Database) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage_day_bridge (
        date TEXT NOT NULL,
        source TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        models_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (date, source)
      );
    `);
  }

  addRun(usage: RunTokenUsage, costUsd = 0): UsageDayReport {
    const date = shanghaiDateString();
    const source = sourceForModel(usage.model);
    const existing = this.db
      .prepare("SELECT * FROM usage_day_bridge WHERE date = ? AND source = ?")
      .get(date, source) as UsageDayRow | undefined;

    const models: Record<string, number> = existing
      ? (JSON.parse(existing.models_json || "{}") as Record<string, number>)
      : {};
    const modelKey = usage.model || "unknown";
    models[modelKey] = (models[modelKey] ?? 0) + costUsd;

    const next = {
      date,
      source,
      input_tokens: (existing?.input_tokens ?? 0) + usage.inputTokens,
      output_tokens: (existing?.output_tokens ?? 0) + usage.outputTokens,
      cache_read_tokens: (existing?.cache_read_tokens ?? 0) + usage.cacheReadTokens,
      cache_write_tokens: (existing?.cache_write_tokens ?? 0) + usage.cacheWriteTokens,
      messages: (existing?.messages ?? 0) + 1,
      cost_usd: (existing?.cost_usd ?? 0) + costUsd,
      models_json: JSON.stringify(models),
    };

    this.db
      .prepare(
        `INSERT INTO usage_day_bridge (
          date, source, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
          messages, cost_usd, models_json
        ) VALUES (
          @date, @source, @input_tokens, @output_tokens, @cache_read_tokens, @cache_write_tokens,
          @messages, @cost_usd, @models_json
        )
        ON CONFLICT(date, source) DO UPDATE SET
          input_tokens = excluded.input_tokens,
          output_tokens = excluded.output_tokens,
          cache_read_tokens = excluded.cache_read_tokens,
          cache_write_tokens = excluded.cache_write_tokens,
          messages = excluded.messages,
          cost_usd = excluded.cost_usd,
          models_json = excluded.models_json`,
      )
      .run(next);

    return {
      date,
      cost_usd: next.cost_usd,
      messages: next.messages,
      input_tokens: next.input_tokens,
      output_tokens: next.output_tokens,
      cache_read_tokens: next.cache_read_tokens,
      cache_creation_tokens: next.cache_write_tokens,
      models,
    };
  }
}

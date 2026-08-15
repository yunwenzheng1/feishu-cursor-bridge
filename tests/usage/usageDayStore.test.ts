import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { UsageDayStore } from "../../src/usage/usageDayStore.js";

describe("UsageDayStore", () => {
  let db: Database.Database;
  afterEach(() => db?.close());

  it("accumulates multiple runs on the same day", () => {
    db = new Database(join(tmpdir(), `fcb-usage-${Date.now()}.sqlite`));
    const store = new UsageDayStore(db);
    const d1 = store.addRun(
      {
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 5,
        cacheWriteTokens: 1,
        totalTokens: 18,
        model: "composer-2.5",
      },
      0,
    );
    const d2 = store.addRun(
      {
        inputTokens: 3,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 4,
        model: "composer-2.5",
      },
      0,
    );
    expect(d2.messages).toBe(2);
    expect(d2.input_tokens).toBe(13);
    expect(d2.output_tokens).toBe(3);
    expect(d1.date).toBe(d2.date);
    expect(d2.models?.["composer-2.5"]).toBe(0);
  });
});

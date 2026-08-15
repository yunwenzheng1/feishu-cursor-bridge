import { describe, it, expect } from "vitest";
import {
  extractUsageFromEvents,
  sourceForModel,
  shanghaiDateString,
} from "../../src/usage/extractUsage.js";
import { createAgentBoardUsageReporter } from "../../src/usage/agentBoardClient.js";

describe("extractUsageFromEvents", () => {
  it("sums usage and turn-ended events", () => {
    const usage = extractUsageFromEvents(
      [
        { type: "assistant" },
        {
          type: "usage",
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 100,
          cacheWriteTokens: 2,
          model: "composer-2.5",
        },
        {
          type: "turn-ended",
          usage: {
            inputTokens: 3,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
      ],
      "fallback-model",
    );
    expect(usage).toEqual({
      inputTokens: 13,
      outputTokens: 6,
      cacheReadTokens: 100,
      cacheWriteTokens: 2,
      totalTokens: 121,
      model: "composer-2.5",
    });
  });

  it("returns null when no usage present", () => {
    expect(extractUsageFromEvents([{ type: "assistant" }], "m")).toBeNull();
  });
});

describe("sourceForModel", () => {
  it("maps openai-like models to codex", () => {
    expect(sourceForModel("gpt-5.5-medium")).toBe("codex");
    expect(sourceForModel("composer-2.5")).toBe("claude");
  });
});

describe("shanghaiDateString", () => {
  it("returns YYYY-MM-DD", () => {
    expect(shanghaiDateString(new Date("2026-08-15T16:00:00Z"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("createAgentBoardUsageReporter", () => {
  it("posts day with numeric model costs only", async () => {
    const bodies: unknown[] = [];
    const reporter = createAgentBoardUsageReporter(
      {
        enabled: true,
        url: "https://work.znlh.work",
        apiKey: "abk_test",
        clientId: "client-1",
      },
      (async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true, written: 1 }), { status: 200 });
      }) as typeof fetch,
    );
    expect(reporter).not.toBeNull();
    await reporter!.reportRunUsage({
      runId: "run-1",
      usage: {
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheWriteTokens: 0,
        totalTokens: 6,
        model: "composer-2.5",
      },
      day: {
        date: "2026-08-15",
        cost_usd: 0,
        messages: 2,
        input_tokens: 10,
        output_tokens: 4,
        cache_read_tokens: 5,
        cache_creation_tokens: 0,
        models: { "composer-2.5": 0 },
      },
    });
    const payload = bodies[0] as {
      reports: Array<{ source: string; days: Array<{ models: Record<string, unknown> }> }>;
    };
    expect(payload.reports[0].source).toBe("claude");
    expect(payload.reports[0].days[0].models["composer-2.5"]).toBe(0);
    expect(typeof payload.reports[0].days[0].models["composer-2.5"]).toBe("number");
  });

  it("returns null when disabled", () => {
    expect(
      createAgentBoardUsageReporter({
        enabled: false,
        url: "https://x",
        apiKey: "k",
        clientId: "c",
      }),
    ).toBeNull();
  });
});

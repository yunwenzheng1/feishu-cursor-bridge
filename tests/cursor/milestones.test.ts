import { describe, it, expect } from "vitest";
import {
  extractFilesFromEvents,
  summarizeAssistantText,
} from "../../src/cursor/milestones.js";

describe("extractFilesFromEvents", () => {
  it("collects unique paths from path/filePath/uri keys", () => {
    const events = [
      { type: "tool_result", path: "src/a.ts" },
      { type: "tool_result", filePath: "src/a.ts" },
      { type: "tool_result", uri: "src/b.tsx" },
      { type: "tool_result", path: "src/c.go" },
    ];
    expect(extractFilesFromEvents(events).sort()).toEqual([
      "src/a.ts",
      "src/b.tsx",
      "src/c.go",
    ]);
  });

  it("ignores non-path-like strings and unknown keys", () => {
    const events = [
      { type: "assistant", path: "not a path" },
      { type: "tool_result", filePath: "README" },
      { type: "tool_result", uri: "https://example.com/x" },
    ];
    // "https://example.com/x" contains "/", so by the "/" rule it is path-like.
    expect(extractFilesFromEvents(events)).toEqual(["https://example.com/x"]);
  });

  it("returns empty for empty input", () => {
    expect(extractFilesFromEvents([])).toEqual([]);
  });

  it("handles non-object events gracefully", () => {
    expect(extractFilesFromEvents([null, undefined, 42, "str"])).toEqual([]);
  });
});

describe("summarizeAssistantText", () => {
  it("concatenates assistant text blocks", () => {
    const events = [
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "Hello " }] },
      },
      { type: "tool_result", path: "src/a.ts" },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "world" }] },
      },
    ];
    expect(summarizeAssistantText(events)).toBe("Hello world");
  });

  it("ignores non-text content blocks", () => {
    const events = [
      {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "x" },
            { type: "text", text: "only" },
          ],
        },
      },
    ];
    expect(summarizeAssistantText(events)).toBe("only");
  });

  it("truncates to 2000 chars", () => {
    const long = "x".repeat(5000);
    const events = [
      { type: "assistant", message: { content: [{ type: "text", text: long }] } },
    ];
    expect(summarizeAssistantText(events).length).toBe(2000);
  });

  it("returns empty string when no assistant text", () => {
    expect(summarizeAssistantText([{ type: "tool_result", path: "a.ts" }])).toBe("");
    expect(summarizeAssistantText([])).toBe("");
  });
});

import { describe, it, expect, vi } from "vitest";
import { buildDispatcher } from "../../src/feishu/wsTransport.js";

describe("startWsTransport (buildDispatcher)", () => {
  // Starting a real WSClient requires network access to Feishu's endpoint and
  // valid credentials, which is not feasible in CI. We smoke-test the
  // registration surface instead — see task-7-report.md for the manual skip
  // note on a full live WS integration test.

  it("registers both im.message.receive_v1 and card.action.trigger handlers", () => {
    const dispatcher = buildDispatcher({
      appId: "cli_test",
      appSecret: "secret",
      handlers: { onMessage: vi.fn(), onCardAction: vi.fn() },
    });

    const handles = dispatcher.handles as Map<string, Function>;
    expect(handles.has("im.message.receive_v1")).toBe(true);
    expect(handles.has("card.action.trigger")).toBe(true);
    expect(handles.has("im.message.message_read_v1")).toBe(true);
    expect(typeof handles.get("im.message.receive_v1")).toBe("function");
    expect(typeof handles.get("card.action.trigger")).toBe("function");
  });

  it("im.message.receive_v1 handler normalizes and dispatches fire-and-forget", async () => {
    const onMessage = vi.fn().mockResolvedValue(undefined);
    const dispatcher = buildDispatcher({
      appId: "cli_test",
      appSecret: "secret",
      handlers: { onMessage, onCardAction: vi.fn() },
    });
    const handler = (dispatcher.handles as Map<string, Function>).get("im.message.receive_v1")!;

    const event = {
      schema: "2.0",
      header: { event_id: "e1", event_type: "im.message.receive_v1", token: "t", app_id: "c", create_time: "1" },
      event: {
        sender: { sender_id: { open_id: "ou_a", user_id: "u_a" }, sender_type: "user" },
        message: {
          message_id: "om_1",
          chat_id: "oc_1",
          chat_type: "p2p",
          message_type: "text",
          content: JSON.stringify({ text: "hi" }),
        },
      },
    };

    const result = handler(event);
    expect(result).toEqual({});
    await new Promise((r) => setTimeout(r, 10));
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0][0].text).toBe("hi");
  });

  it("card.action.trigger handler normalizes and dispatches fire-and-forget", async () => {
    const onCardAction = vi.fn().mockResolvedValue(undefined);
    const dispatcher = buildDispatcher({
      appId: "cli_test",
      appSecret: "secret",
      handlers: { onMessage: vi.fn(), onCardAction },
    });
    const handler = (dispatcher.handles as Map<string, Function>).get("card.action.trigger")!;

    const event = {
      schema: "2.0",
      header: { event_id: "e2", event_type: "card.action.trigger", token: "t", app_id: "c", create_time: "1" },
      event: {
        operator: { operator_id: { open_id: "ou_a" } },
        action: { tag: "button", value: { action: "cancel", threadKey: "oc:om" } },
      },
    };

    const result = handler(event);
    expect(result).toEqual({});
    await new Promise((r) => setTimeout(r, 10));
    expect(onCardAction).toHaveBeenCalledTimes(1);
    expect(onCardAction.mock.calls[0][0].action).toBe("cancel");
  });
});

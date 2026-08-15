import { describe, it, expect } from "vitest";
import { normalizeMessageEvent, normalizeCardAction } from "../../src/feishu/normalize.js";

const BOT_OPEN_ID = "ou_bot123";

const messageReceiveFixture = {
  schema: "2.0",
  header: {
    event_id: "evt_msg_1",
    event_type: "im.message.receive_v1",
    create_time: "1700000000",
    token: "t",
    app_id: "cli_x",
  },
  event: {
    sender: {
      sender_id: {
        open_id: "ou_user_a",
        user_id: "u_a",
        union_id: "on_a",
      },
      sender_type: "user",
    },
    message: {
      message_id: "om_msg_1",
      root_id: "om_root",
      parent_id: "om_parent",
      chat_id: "oc_chat_1",
      chat_type: "group",
      message_type: "text",
      content: JSON.stringify({
        text: `<at user_id="${BOT_OPEN_ID}">Cursor Bot</at> fix the login bug`,
      }),
      mentions: [
        {
          key: "@_user_1",
          id: { open_id: BOT_OPEN_ID, user_id: "u_bot" },
          name: "Cursor Bot",
          tenant_key: "tk",
        },
      ],
    },
  },
};

const cardActionFixture = {
  schema: "2.0",
  header: {
    event_id: "evt_card_1",
    event_type: "card.action.trigger",
    create_time: "1700000001",
    token: "t",
    app_id: "cli_x",
  },
  event: {
    operator: {
      operator_id: {
        open_id: "ou_user_a",
        user_id: "u_a",
        union_id: "on_a",
      },
      tenant_key: "tk",
    },
    action: {
      value: {
        action: "select_project",
        projectId: "crm",
        threadKey: "oc_chat_1:om_root",
      },
      tag: "button",
    },
  },
};

describe("normalizeMessageEvent", () => {
  it("extracts text from im.message.receive_v1 and strips mention", () => {
    const msg = normalizeMessageEvent(messageReceiveFixture);
    expect(msg).toEqual({
      openId: "ou_user_a",
      employeeId: "u_a",
      chatId: "oc_chat_1",
      messageId: "om_msg_1",
      rootId: "om_root",
      text: "fix the login bug",
      mentionBot: true,
      attachments: [],
    });
  });

  it("sets mentionBot when text contains @_user_ token without mentions array", () => {
    const raw = structuredClone(messageReceiveFixture);
    raw.event.message.content = JSON.stringify({ text: "@_user_1 please help" });
    (raw.event.message as { mentions?: unknown }).mentions = undefined;
    const msg = normalizeMessageEvent(raw);
    expect(msg?.mentionBot).toBe(true);
    expect(msg?.text).toBe("please help");
  });

  it("sets mentionBot on consecutive normalizeMessageEvent calls with @_user_ text", () => {
    const raw = structuredClone(messageReceiveFixture);
    raw.event.message.content = JSON.stringify({ text: "@_user_1 please help" });
    (raw.event.message as { mentions?: unknown }).mentions = undefined;
    expect(normalizeMessageEvent(raw)?.mentionBot).toBe(true);
    expect(normalizeMessageEvent(raw)?.mentionBot).toBe(true);
  });

  it("uses thread_id or parent_id when root_id absent", () => {
    const raw = structuredClone(messageReceiveFixture);
    raw.event.message.root_id = undefined as unknown as string;
    expect(normalizeMessageEvent(raw)?.rootId).toBe("om_parent");

    raw.event.message.parent_id = undefined as unknown as string;
    (raw.event.message as { thread_id?: string }).thread_id = "om_thread";
    expect(normalizeMessageEvent(raw)?.rootId).toBe("om_thread");
  });

  it("returns null rootId when no thread fields", () => {
    const raw = structuredClone(messageReceiveFixture);
    raw.event.message.root_id = undefined as unknown as string;
    raw.event.message.parent_id = undefined as unknown as string;
    expect(normalizeMessageEvent(raw)?.rootId).toBeNull();
  });

  it("returns null for non-message events", () => {
    expect(normalizeMessageEvent({ header: { event_type: "other" } })).toBeNull();
  });

  it("accepts EventDispatcher flattened payload (WS long-connection shape)", () => {
    // @larksuiteoapi/node-sdk RequestHandle.parse merges header+event to top level
    const flattened = {
      event_type: "im.message.receive_v1",
      event_id: "evt_msg_1",
      app_id: "cli_x",
      sender: messageReceiveFixture.event.sender,
      message: messageReceiveFixture.event.message,
    };
    const msg = normalizeMessageEvent(flattened);
    expect(msg).toEqual({
      openId: "ou_user_a",
      employeeId: "u_a",
      chatId: "oc_chat_1",
      messageId: "om_msg_1",
      rootId: "om_root",
      text: "fix the login bug",
      mentionBot: true,
      attachments: [],
    });
  });

  it("parses post rich text with TID, image and file", () => {
    const raw = structuredClone(messageReceiveFixture);
    raw.event.message.message_type = "post";
    raw.event.message.content = JSON.stringify({
      zh_cn: {
        title: "",
        content: [
          [
            { tag: "at", user_id: BOT_OPEN_ID, user_name: "Cursor Bot" },
            { tag: "text", text: " 分析 SIT 报错 TID: acb123xyz 原因如下" },
          ],
          [{ tag: "img", image_key: "img_abc" }],
          [{ tag: "file", file_key: "file_xyz", file_name: "error.log" }],
          [{ tag: "media", file_key: "file_media_1" }],
        ],
      },
    });
    const msg = normalizeMessageEvent(raw);
    expect(msg?.text).toContain("分析 SIT 报错 TID: acb123xyz");
    expect(msg?.text).toContain("[图片:img_abc]");
    expect(msg?.text).toContain("[文件:error.log]");
    expect(msg?.attachments).toEqual([
      { kind: "image", key: "img_abc" },
      { kind: "file", key: "file_xyz", fileName: "error.log" },
      { kind: "file", key: "file_media_1" },
    ]);
  });

  it("parses standalone image and file message types", () => {
    const imgRaw = structuredClone(messageReceiveFixture);
    imgRaw.event.message.message_type = "image";
    imgRaw.event.message.content = JSON.stringify({ image_key: "img_only" });
    expect(normalizeMessageEvent(imgRaw)?.attachments).toEqual([
      { kind: "image", key: "img_only" },
    ]);

    const fileRaw = structuredClone(messageReceiveFixture);
    fileRaw.event.message.message_type = "file";
    fileRaw.event.message.content = JSON.stringify({
      file_key: "file_only",
      file_name: "dump.xlsx",
    });
    const fileMsg = normalizeMessageEvent(fileRaw);
    expect(fileMsg?.text).toContain("dump.xlsx");
    expect(fileMsg?.attachments).toEqual([
      { kind: "file", key: "file_only", fileName: "dump.xlsx" },
    ]);
  });
});

describe("normalizeCardAction", () => {
  it("maps select_project from card.action.trigger", () => {
    expect(normalizeCardAction(cardActionFixture)).toEqual({
      openId: "ou_user_a",
      action: "select_project",
      projectId: "crm",
      threadKey: "oc_chat_1:om_root",
    });
  });

  it("parses stringified action value", () => {
    const raw = structuredClone(cardActionFixture);
    raw.event.action.value = JSON.stringify({
      action: "confirm",
      token: "tok_1",
      threadKey: "oc:om",
    }) as unknown as typeof raw.event.action.value;
    expect(normalizeCardAction(raw)).toEqual({
      openId: "ou_user_a",
      action: "confirm",
      token: "tok_1",
      threadKey: "oc:om",
    });
  });

  it("returns null for unknown action or missing operator", () => {
    const raw = structuredClone(cardActionFixture);
    (raw.event.action as { value: unknown }).value = { action: "unknown", threadKey: "k" };
    expect(normalizeCardAction(raw)).toBeNull();

    const noOp = structuredClone(cardActionFixture);
    noOp.event.operator = undefined as unknown as typeof noOp.event.operator;
    expect(normalizeCardAction(noOp)).toBeNull();
  });

  it("accepts EventDispatcher flattened card.action.trigger payload", () => {
    const flattened = {
      event_type: "card.action.trigger",
      operator: cardActionFixture.event.operator,
      action: cardActionFixture.event.action,
    };
    expect(normalizeCardAction(flattened)).toEqual({
      openId: "ou_user_a",
      action: "select_project",
      projectId: "crm",
      threadKey: "oc_chat_1:om_root",
    });
  });

  it("accepts official card.action.trigger operator.open_id (no operator_id nest)", () => {
    const flattened = {
      schema: "2.0",
      event_id: "evt_card_live",
      token: "t",
      create_time: "1",
      event_type: "card.action.trigger",
      tenant_key: "tk",
      app_id: "cli_x",
      operator: {
        tenant_key: "tk",
        user_id: "u_a",
        open_id: "ou_f11fce754e60cb95d99a7ec4e54d7e68",
      },
      action: {
        tag: "button",
        value: {
          action: "confirm",
          token: "tok_live",
          threadKey: "oc_chat:om_root",
        },
      },
      host: "im_message",
      context: { open_message_id: "om_x", open_chat_id: "oc_chat" },
    };
    expect(normalizeCardAction(flattened)).toEqual({
      openId: "ou_f11fce754e60cb95d99a7ec4e54d7e68",
      action: "confirm",
      token: "tok_live",
      threadKey: "oc_chat:om_root",
    });
  });
});

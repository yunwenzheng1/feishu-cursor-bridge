import type {
  CardAction,
  CardActionType,
  IncomingMessage,
  MessageAttachment,
} from "./types.js";

const CARD_ACTIONS = new Set<CardActionType>([
  "select_project",
  "confirm",
  "cancel",
  "switch_project",
]);

const AT_TAG_RE = /<at[^>]*>.*?<\/at>/gi;
const USER_MENTION_RE = /@_user_\d+/;
const MD_IMG_RE = /!\[[^\]]*\]\((img_[^)\s]+)\)/g;
const LOCALE_PRIORITY = ["zh_cn", "en_us", "ja_jp"] as const;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function readString(obj: Record<string, unknown> | null, key: string): string | undefined {
  const v = obj?.[key];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function readOpenId(idObj: unknown): string | undefined {
  const rec = asRecord(idObj);
  return readString(rec, "open_id");
}

function stripMentions(text: string): string {
  return text.replace(AT_TAG_RE, "").replace(new RegExp(USER_MENTION_RE.source, "g"), "").replace(/\s+/g, " ").trim();
}

function hasBotMention(text: string, mentions: unknown, botOpenIds?: Set<string>): boolean {
  if (USER_MENTION_RE.test(text)) return true;
  if (!Array.isArray(mentions)) return false;
  for (const m of mentions) {
    const mention = asRecord(m);
    const id = asRecord(mention?.id);
    const openId = readString(id, "open_id");
    if (openId && botOpenIds?.has(openId)) return true;
    if (readString(mention, "key")?.startsWith("@_user_")) return true;
  }
  return false;
}

function resolveRootId(message: Record<string, unknown>): string | null {
  return (
    readString(message, "root_id") ??
    readString(message, "thread_id") ??
    readString(message, "parent_id") ??
    null
  );
}

function parseActionValue(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    try {
      return asRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return asRecord(raw);
}

function safeParseJson(content: unknown): unknown {
  if (typeof content !== "string" || !content) return null;
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

function pushUnique(attachments: MessageAttachment[], item: MessageAttachment): void {
  if (attachments.some((a) => a.kind === item.kind && a.key === item.key)) return;
  attachments.push(item);
}

function unwrapPostLocale(parsed: Record<string, unknown>): Record<string, unknown> | null {
  if ("title" in parsed || "content" in parsed || "content_v2" in parsed) return parsed;
  for (const loc of LOCALE_PRIORITY) {
    const hit = asRecord(parsed[loc]);
    if (hit) return hit;
  }
  for (const key of Object.keys(parsed)) {
    const hit = asRecord(parsed[key]);
    if (hit && ("content" in hit || "title" in hit || "content_v2" in hit)) return hit;
  }
  return null;
}

function extractMdImageKeys(md: string, attachments: MessageAttachment[]): void {
  MD_IMG_RE.lastIndex = 0;
  for (const m of md.matchAll(MD_IMG_RE)) {
    const key = m[1];
    if (key) pushUnique(attachments, { kind: "image", key });
  }
}

function renderPostElement(
  el: Record<string, unknown>,
  attachments: MessageAttachment[],
): string {
  const tag = readString(el, "tag") ?? "";
  switch (tag) {
    case "text":
      return readString(el, "text") ?? "";
    case "a": {
      const label = readString(el, "text") ?? readString(el, "href") ?? "";
      const href = readString(el, "href");
      return href ? `${label}(${href})` : label;
    }
    case "at": {
      const userId = readString(el, "user_id") ?? "";
      if (userId === "all" || userId === "all_members") return "@all";
      return readString(el, "user_name") ? `@${readString(el, "user_name")}` : `@${userId}`;
    }
    case "img": {
      const key = readString(el, "image_key");
      if (key) {
        pushUnique(attachments, { kind: "image", key });
        return `[图片:${key}]`;
      }
      return "";
    }
    case "media": {
      const key = readString(el, "file_key");
      if (key) {
        pushUnique(attachments, { kind: "file", key, fileName: readString(el, "file_name") });
        return `[视频/媒体:${key}]`;
      }
      return "";
    }
    case "file": {
      const key = readString(el, "file_key");
      if (key) {
        const fileName = readString(el, "file_name");
        pushUnique(attachments, { kind: "file", key, fileName });
        return fileName ? `[文件:${fileName}]` : `[文件:${key}]`;
      }
      return "";
    }
    case "code_block": {
      const lang = readString(el, "language") ?? "";
      const code = readString(el, "text") ?? "";
      return `\n\`\`\`${lang}\n${code}\n\`\`\`\n`;
    }
    case "md": {
      const md = readString(el, "text") ?? "";
      extractMdImageKeys(md, attachments);
      return md;
    }
    case "emotion":
      return readString(el, "emoji_type") ? `[表情:${readString(el, "emoji_type")}]` : "";
    case "hr":
      return "\n---\n";
    default:
      return readString(el, "text") ?? "";
  }
}

function parsePostBody(body: Record<string, unknown>): { text: string; attachments: MessageAttachment[] } {
  const attachments: MessageAttachment[] = [];
  const lines: string[] = [];
  const title = readString(body, "title");
  if (title) {
    lines.push(title);
    lines.push("");
  }

  const content = body.content;
  if (Array.isArray(content)) {
    for (const paragraph of content) {
      if (!Array.isArray(paragraph)) continue;
      let line = "";
      for (const rawEl of paragraph) {
        const el = asRecord(rawEl);
        if (!el) continue;
        line += renderPostElement(el, attachments);
      }
      lines.push(line);
    }
  }

  // content_v2 (md-heavy layout) — still harvest text/resources
  const contentV2 = body.content_v2;
  if (Array.isArray(contentV2)) {
    for (const paragraph of contentV2) {
      if (!Array.isArray(paragraph)) continue;
      let line = "";
      for (const rawEl of paragraph) {
        const el = asRecord(rawEl);
        if (!el) continue;
        line += renderPostElement(el, attachments);
      }
      if (line.trim()) lines.push(line);
    }
  }

  return { text: lines.join("\n").trim(), attachments };
}

export type ParsedMessageContent = {
  text: string;
  attachments: MessageAttachment[];
};

/**
 * Parse Feishu message.content JSON by message_type.
 * Supports text / post / image / file / media / audio.
 */
export function parseMessageContent(
  content: unknown,
  messageType: string | undefined,
): ParsedMessageContent {
  const attachments: MessageAttachment[] = [];
  const type = (messageType ?? "text").toLowerCase();
  const parsed = safeParseJson(content);

  if (type === "text") {
    if (parsed && typeof parsed === "object") {
      const text = readString(asRecord(parsed), "text") ?? "";
      return { text, attachments };
    }
    return { text: typeof content === "string" ? content : "", attachments };
  }

  if (type === "post") {
    const root = asRecord(parsed);
    if (!root) return { text: "", attachments };
    const body = unwrapPostLocale(root);
    if (!body) return { text: "", attachments };
    return parsePostBody(body);
  }

  if (type === "image") {
    const key = readString(asRecord(parsed), "image_key");
    if (key) pushUnique(attachments, { kind: "image", key });
    return { text: key ? `[图片:${key}]` : "[图片]", attachments };
  }

  if (type === "file" || type === "media" || type === "audio") {
    const rec = asRecord(parsed);
    const key = readString(rec, "file_key");
    const fileName = readString(rec, "file_name");
    if (key) pushUnique(attachments, { kind: "file", key, fileName });
    const label =
      type === "audio" ? "语音" : type === "media" ? "视频" : "文件";
    if (fileName) return { text: `[${label}:${fileName}]`, attachments };
    if (key) return { text: `[${label}:${key}]`, attachments };
    return { text: `[${label}]`, attachments };
  }

  // Fallback: try text field, then post-shaped payload
  const rec = asRecord(parsed);
  if (rec) {
    const text = readString(rec, "text");
    if (text) return { text, attachments };
    const body = unwrapPostLocale(rec);
    if (body && (body.content || body.title)) return parsePostBody(body);
  }
  return { text: typeof content === "string" ? content : "", attachments };
}

export function normalizeMessageEvent(raw: unknown): IncomingMessage | null {
  const root = asRecord(raw);
  if (!root) return null;

  // Webhook / raw body: { header: { event_type }, event: { sender, message } }
  // WS EventDispatcher: RequestHandle.parse flattens to { event_type, sender, message, ... }
  const header = asRecord(root.header);
  const nestedEvent = asRecord(root.event);
  const eventType =
    readString(header, "event_type") ?? readString(root, "event_type") ?? undefined;
  if (eventType !== "im.message.receive_v1") return null;

  const eventBody = nestedEvent ?? root;
  const sender = asRecord(eventBody.sender);
  const senderId = asRecord(sender?.sender_id);
  const message = asRecord(eventBody.message);
  if (!message) return null;

  const openId = readOpenId(senderId);
  const chatId = readString(message, "chat_id");
  const messageId = readString(message, "message_id");
  if (!openId || !chatId || !messageId) return null;

  const messageType = readString(message, "message_type") ?? readString(message, "msg_type");
  const { text: rawText, attachments } = parseMessageContent(message.content, messageType);
  const mentionBot = hasBotMention(rawText, message.mentions);
  const text = stripMentions(rawText);
  const employeeId = readString(senderId, "user_id");

  return {
    openId,
    employeeId,
    chatId,
    messageId,
    rootId: resolveRootId(message),
    text,
    mentionBot,
    attachments,
  };
}

export function normalizeCardAction(raw: unknown): CardAction | null {
  const root = asRecord(raw);
  if (!root) return null;

  const header = asRecord(root.header);
  const nestedEvent = asRecord(root.event);
  const eventType =
    readString(header, "event_type") ?? readString(root, "event_type") ?? undefined;
  if (eventType !== "card.action.trigger") return null;

  const eventBody = nestedEvent ?? root;
  const operator = asRecord(eventBody.operator);
  // card.action.trigger: operator.open_id (docs). Some payloads nest operator_id.
  const openId = readOpenId(operator) ?? readOpenId(operator?.operator_id);
  if (!openId) return null;

  const action = asRecord(eventBody.action);
  const value = parseActionValue(action?.value);
  if (!value) return null;

  const actionType = value.action;
  if (typeof actionType !== "string" || !CARD_ACTIONS.has(actionType as CardActionType)) {
    return null;
  }

  const threadKey = readString(value, "threadKey") ?? readString(value, "thread_key");
  if (!threadKey) return null;

  const result: CardAction = {
    openId,
    action: actionType as CardActionType,
    threadKey,
  };

  const projectId = readString(value, "projectId");
  if (projectId) result.projectId = projectId;

  const token = readString(value, "token");
  if (token) result.token = token;

  return result;
}

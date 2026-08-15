import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Client } from "@larksuiteoapi/node-sdk";
import { createLogger } from "../logging.js";

const log = createLogger("feishu.client");

export type FeishuClientOptions = {
  appId: string;
  appSecret: string;
  domain?: string;
};

export type DownloadMessageResourceOpts = {
  messageId: string;
  fileKey: string;
  /** Feishu resource type: image | file */
  type: "image" | "file";
  destPath: string;
};

export class FeishuClient {
  private readonly client: Client;

  constructor(opts: FeishuClientOptions) {
    this.client = new Client({
      appId: opts.appId,
      appSecret: opts.appSecret,
      domain: opts.domain ?? "https://open.feishu.cn",
      disableTokenCache: false,
    });
  }

  /** Expose the raw Lark Client for advanced use cases. */
  get raw(): Client {
    return this.client;
  }

  /**
   * Download an image/file attached to a message via
   * im/v1/messages/:message_id/resources/:file_key
   */
  async downloadMessageResource(opts: DownloadMessageResourceOpts): Promise<void> {
    const { messageId, fileKey, type, destPath } = opts;
    try {
      mkdirSync(dirname(destPath), { recursive: true });
      const res = await this.client.im.v1.messageResource.get({
        path: { message_id: messageId, file_key: fileKey },
        params: { type },
      });
      await res.writeFile(destPath);
    } catch (err) {
      log.error("downloadMessageResource failed", {
        messageId,
        fileKey,
        type,
        destPath,
        err: String(err),
      });
      throw err;
    }
  }

  /**
   * Send a plain text message to a chat.
   * When `rootId` is set, uses message.reply with `reply_in_thread: true`
   * (caller must only pass a real topic root_id — never a top-level message id,
   * or Feishu will create a new topic for every reply).
   */
  async replyText(chatId: string, text: string, rootId?: string | null): Promise<void> {
    const content = JSON.stringify({ text });
    try {
      if (rootId) {
        await this.client.im.v1.message.reply({
          data: { content, msg_type: "text", reply_in_thread: true },
          path: { message_id: rootId },
        });
      } else {
        await this.client.im.v1.message.create({
          data: { receive_id: chatId, msg_type: "text", content },
          params: { receive_id_type: "chat_id" },
        });
      }
    } catch (err) {
      log.error("replyText failed", { chatId, rootId: rootId ?? null, err: String(err) });
      throw err;
    }
  }

  /**
   * Send an interactive card to a chat.
   * Same threading rules as `replyText`: only pass topic root_id when already in a topic.
   */
  async sendCard(chatId: string, card: object, rootId?: string | null): Promise<void> {
    const content = JSON.stringify(card);
    try {
      if (rootId) {
        await this.client.im.v1.message.reply({
          data: { content, msg_type: "interactive", reply_in_thread: true },
          path: { message_id: rootId },
        });
      } else {
        await this.client.im.v1.message.create({
          data: { receive_id: chatId, msg_type: "interactive", content },
          params: { receive_id_type: "chat_id" },
        });
      }
    } catch (err) {
      log.error("sendCard failed", { chatId, rootId: rootId ?? null, err: String(err) });
      throw err;
    }
  }
}

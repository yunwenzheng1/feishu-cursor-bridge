import { createServer, type Server } from "node:http";
import { AESCipher } from "@larksuiteoapi/node-sdk";
import { createLogger } from "../logging.js";
import { normalizeCardAction, normalizeMessageEvent } from "./normalize.js";
import type { CardAction, IncomingMessage } from "./types.js";

const log = createLogger("feishu.webhook");

export type BridgeHandlers = {
  onMessage: (msg: IncomingMessage) => Promise<void>;
  onCardAction: (action: CardAction) => Promise<void>;
};

export type WebhookServerOptions = {
  port: number;
  verificationToken?: string;
  encryptKey?: string;
  handlers: BridgeHandlers;
  onHealth?: () => object;
};

export type WebhookServerHandle = {
  port: number;
  readonly listening: boolean;
  close(): Promise<void>;
};

/**
 * Decrypt a Feishu encrypted webhook envelope (`{ encrypt: "..." }`) using the
 * AES-256-CBC scheme shared by `@larksuiteoapi/node-sdk`'s `AESCipher`. Returns
 * the parsed plaintext object, or `null` if `encrypt` is missing/empty. Throws
 * on decrypt/parse failure (caller is responsible for translating to an HTTP
 * error). Extracted as its own export so it can be unit-tested in isolation.
 */
export function decryptFeishuEnvelope(encryptKey: string, encrypt: string): Record<string, unknown> {
  if (!encryptKey) throw new Error("encrypt_key_required");
  if (!encrypt) throw new Error("empty_encrypt_field");
  const cipher = new AESCipher(encryptKey);
  const plaintext = cipher.decrypt(encrypt);
  const parsed = JSON.parse(plaintext) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid_decrypted_payload");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Start a minimal HTTP webhook server that handles Feishu's
 * `url_verification` challenge, exposes `/health`, and dispatches
 * `im.message.receive_v1` and `card.action.trigger` events to the supplied
 * handlers fire-and-forget (HTTP 200 returns immediately, before the handler
 * completes — required so Feishu does not retry).
 */
export function startWebhookServer(opts: WebhookServerOptions): WebhookServerHandle {
  const server: Server = createServer(async (req, res) => {
    try {
      const url = req.url ?? "/";

      if (req.method === "GET" && url === "/health") {
        const body = opts.onHealth ? opts.onHealth() : { ok: true, ts: Date.now() };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
        return;
      }

      if (url !== "/webhook" || req.method !== "POST") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const raw = Buffer.concat(chunks).toString("utf8");

      let record: Record<string, unknown> | null;
      try {
        const parsed = JSON.parse(raw) as unknown;
        record = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_json" }));
        return;
      }

      if (!record) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_body" }));
        return;
      }

      // Feishu encrypted webhook envelope: when Encrypt Key is enabled in the
      // console, every event (including the url_verification challenge) arrives
      // as `{ encrypt: "<base64>" }` and must be decrypted before any further
      // handling.
      if (typeof record.encrypt === "string" && record.encrypt.length > 0) {
        if (!opts.encryptKey) {
          log.error("received encrypted webhook but no encryptKey configured");
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "encrypt_key_not_configured" }));
          return;
        }
        try {
          const decrypted = decryptFeishuEnvelope(opts.encryptKey, record.encrypt);
          // Replace the in-flight record contents with the decrypted payload
          // and continue through the normal challenge + token + dispatch flow.
          Object.keys(record).forEach((k) => delete record[k]);
          Object.assign(record, decrypted);
        } catch (err) {
          log.error("webhook decrypt failed", { err: String(err) });
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "decrypt_failed" }));
          return;
        }
      }

      // URL verification challenge handshake.
      if (record.type === "url_verification") {
        if (opts.verificationToken) {
          const token = typeof record.token === "string" ? record.token : "";
          if (token !== opts.verificationToken) {
            res.writeHead(401, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_token" }));
            return;
          }
        }
        const challenge = typeof record.challenge === "string" ? record.challenge : "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ challenge }));
        return;
      }

      // For event payloads, verify token from header when configured.
      if (opts.verificationToken) {
        const header = (record.header ?? null) as Record<string, unknown> | null;
        const token = header && typeof header.token === "string" ? header.token : "";
        if (token !== opts.verificationToken) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_token" }));
          return;
        }
      }

      const header = (record.header ?? null) as Record<string, unknown> | null;
      const eventType = header && typeof header.event_type === "string" ? header.event_type : "";

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));

      if (eventType === "im.message.receive_v1") {
        const msg = normalizeMessageEvent(record);
        if (msg) {
          void opts.handlers.onMessage(msg).catch((err) => {
            log.error("onMessage handler failed", { err: String(err) });
          });
        }
      } else if (eventType === "card.action.trigger") {
        const action = normalizeCardAction(record);
        if (action) {
          void opts.handlers.onCardAction(action).catch((err) => {
            log.error("onCardAction handler failed", { err: String(err) });
          });
        }
      }
    } catch (err) {
      log.error("webhook request failed", { err: String(err) });
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "internal" }));
      }
    }
  });

  server.listen(opts.port);

  return {
    get port() {
      const addr = server.address();
      return typeof addr === "object" && addr ? addr.port : opts.port;
    },
    get listening() {
      return server.listening;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

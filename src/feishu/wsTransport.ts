import { Client, EventDispatcher, WSClient } from "@larksuiteoapi/node-sdk";
import { createLogger } from "../logging.js";
import { normalizeCardAction, normalizeMessageEvent } from "./normalize.js";
import type { CardAction, IncomingMessage } from "./types.js";

const log = createLogger("feishu.ws");

export type WsTransportOptions = {
  appId: string;
  appSecret: string;
  handlers: {
    onMessage: (msg: IncomingMessage) => Promise<void>;
    onCardAction: (action: CardAction) => Promise<void>;
  };
  verificationToken?: string;
  encryptKey?: string;
  domain?: string;
};

export type WsTransportHandle = {
  stop(): Promise<void>;
};

/**
 * Build the EventDispatcher registration map without starting the WS client.
 * Exported so unit tests can verify both event keys are registered without
 * hitting the Feishu WebSocket endpoint.
 */
export function buildDispatcher(opts: WsTransportOptions): EventDispatcher {
  const dispatcher = new EventDispatcher({
    verificationToken: opts.verificationToken ?? "",
    encryptKey: opts.encryptKey ?? "",
  });

  dispatcher.register({
    "im.message.receive_v1": (data: unknown) => {
      const msg = normalizeMessageEvent(data);
      if (msg) {
        void opts.handlers.onMessage(msg).catch((err) => {
          log.error("onMessage handler failed", { err: String(err) });
        });
      } else {
        log.warn("normalizeMessageEvent returned null", {
          keys: data && typeof data === "object" ? Object.keys(data as object) : [],
        });
      }
      return {};
    },
    "card.action.trigger": (data: unknown) => {
      const action = normalizeCardAction(data);
      if (action) {
        void opts.handlers.onCardAction(action).catch((err) => {
          log.error("onCardAction handler failed", { err: String(err) });
        });
      } else {
        log.warn("normalizeCardAction returned null", {
          keys: data && typeof data === "object" ? Object.keys(data as object) : [],
        });
      }
      // Return a toast object for the Feishu card UI (no-op when no toast).
      return {};
    },
    // Feishu also pushes read-receipts when IM events are subscribed.
    // Without a handler the SDK logs: "no im.message.message_read_v1 handle".
    "im.message.message_read_v1": () => ({}),
  });

  return dispatcher;
}

/**
 * Start a Feishu long-lived WebSocket transport. Resolves once the underlying
 * WSClient has completed its first handshake (or immediately if `onReady` is
 * not awaited — the SDK fires `onReady` after the first connect).
 *
 * Note: starting the WS client requires network access to Feishu's endpoint.
 * In CI / offline environments, prefer `buildDispatcher` for unit testing the
 * registration map.
 */
export async function startWsTransport(opts: WsTransportOptions): Promise<WsTransportHandle> {
  const dispatcher = buildDispatcher(opts);

  const wsClient = new WSClient({
    appId: opts.appId,
    appSecret: opts.appSecret,
    domain: opts.domain,
    autoReconnect: true,
  });

  await wsClient.start({ eventDispatcher: dispatcher });

  return {
    async stop() {
      try {
        wsClient.close({ force: false });
      } catch (err) {
        log.warn("ws close failed", { err: String(err) });
      }
    },
  };
}

// Re-export the raw Client constructor helper for callers that need it.
export function createLarkClient(opts: { appId: string; appSecret: string; domain?: string }): Client {
  return new Client({
    appId: opts.appId,
    appSecret: opts.appSecret,
    domain: opts.domain ?? "https://open.feishu.cn",
  });
}

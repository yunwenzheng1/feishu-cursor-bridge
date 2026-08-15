import { describe, it, expect, vi, afterEach } from "vitest";
import { startWebhookServer, decryptFeishuEnvelope } from "../../src/feishu/webhookServer.js";

type ServerHandle = ReturnType<typeof startWebhookServer>;

const TOKEN = "tok_abc";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = require("node:http").createServer();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (typeof addr === "object" && addr) resolve(addr.port);
      else reject(new Error("no port"));
      srv.close();
    });
  });
}

async function withServer(
  opts: Parameters<typeof startWebhookServer>[0],
  fn: (base: string) => Promise<void>
) {
  const server = startWebhookServer(opts);
  await new Promise<void>((resolve) => {
    const interval = setInterval(() => {
      if ((server as unknown as { listening?: boolean }).listening) {
        clearInterval(interval);
        resolve();
      }
    }, 10);
  });
  const port = (server as unknown as { port: number }).port;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await server.close();
  }
}

describe("startWebhookServer", () => {
  let servers: ServerHandle[] = [];
  afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
  });

  it("answers url_verification challenge", async () => {
    const onMessage = vi.fn();
    const port = await freePort();
    const server = startWebhookServer({ port, verificationToken: TOKEN, handlers: { onMessage, onCardAction: vi.fn() } });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const i = setInterval(() => {
        if ((server as unknown as { listening?: boolean }).listening) {
          clearInterval(i);
          resolve();
        }
      }, 10);
    });

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "ch-xyz", token: TOKEN }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { challenge: string };
    expect(json.challenge).toBe("ch-xyz");
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("rejects challenge with wrong verification token", async () => {
    const port = await freePort();
    const server = startWebhookServer({ port, verificationToken: TOKEN, handlers: { onMessage: vi.fn(), onCardAction: vi.fn() } });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const i = setInterval(() => {
        if ((server as unknown as { listening?: boolean }).listening) {
          clearInterval(i);
          resolve();
        }
      }, 10);
    });

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "ch-xyz", token: "wrong" }),
    });
    expect(res.status).toBe(401);
  });

  it("exposes /health returning JSON", async () => {
    const port = await freePort();
    const server = startWebhookServer({
      port,
      handlers: { onMessage: vi.fn(), onCardAction: vi.fn() },
      onHealth: () => ({ ok: true, uptime: 1 }),
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const i = setInterval(() => {
        if ((server as unknown as { listening?: boolean }).listening) {
          clearInterval(i);
          resolve();
        }
      }, 10);
    });

    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; uptime: number };
    expect(json.ok).toBe(true);
    expect(json.uptime).toBe(1);
  });

  it("dispatches im.message.receive_v1 fire-and-forget and returns 200 immediately", async () => {
    const onMessage = vi.fn().mockResolvedValue(undefined);
    const port = await freePort();
    const server = startWebhookServer({ port, verificationToken: TOKEN, handlers: { onMessage, onCardAction: vi.fn() } });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const i = setInterval(() => {
        if ((server as unknown as { listening?: boolean }).listening) {
          clearInterval(i);
          resolve();
        }
      }, 10);
    });

    const event = {
      schema: "2.0",
      header: {
        event_id: "evt_1",
        event_type: "im.message.receive_v1",
        token: TOKEN,
        app_id: "cli_x",
        create_time: "1700000000",
      },
      event: {
        sender: { sender_id: { open_id: "ou_a", user_id: "u_a" }, sender_type: "user" },
        message: {
          message_id: "om_1",
          chat_id: "oc_1",
          chat_type: "p2p",
          message_type: "text",
          content: JSON.stringify({ text: "hello" }),
        },
      },
    };

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    });
    expect(res.status).toBe(200);
    // handler is invoked fire-and-forget; give it a tick
    await new Promise((r) => setTimeout(r, 20));
    expect(onMessage).toHaveBeenCalledTimes(1);
    const arg = onMessage.mock.calls[0][0];
    expect(arg.chatId).toBe("oc_1");
    expect(arg.text).toBe("hello");
  });

  it("dispatches card.action.trigger fire-and-forget", async () => {
    const onCardAction = vi.fn().mockResolvedValue(undefined);
    const port = await freePort();
    const server = startWebhookServer({ port, verificationToken: TOKEN, handlers: { onMessage: vi.fn(), onCardAction } });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const i = setInterval(() => {
        if ((server as unknown as { listening?: boolean }).listening) {
          clearInterval(i);
          resolve();
        }
      }, 10);
    });

    const event = {
      schema: "2.0",
      header: {
        event_id: "evt_2",
        event_type: "card.action.trigger",
        token: TOKEN,
        app_id: "cli_x",
        create_time: "1700000001",
      },
      event: {
        operator: { operator_id: { open_id: "ou_a" } },
        action: {
          tag: "button",
          value: { action: "confirm", token: "t1", threadKey: "oc:om" },
        },
      },
    };

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(onCardAction).toHaveBeenCalledTimes(1);
    expect(onCardAction.mock.calls[0][0].action).toBe("confirm");
  });

  it("returns 400 on non-JSON body", async () => {
    const port = await freePort();
    const server = startWebhookServer({ port, handlers: { onMessage: vi.fn(), onCardAction: vi.fn() } });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const i = setInterval(() => {
        if ((server as unknown as { listening?: boolean }).listening) {
          clearInterval(i);
          resolve();
        }
      }, 10);
    });

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      body: "not json",
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 with encrypt_key_not_configured when body is encrypted but no encryptKey set", async () => {
    const port = await freePort();
    const server = startWebhookServer({
      port,
      verificationToken: TOKEN,
      handlers: { onMessage: vi.fn(), onCardAction: vi.fn() },
    });
    servers.push(server);
    await waitForListening(server);

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ encrypt: "some-ciphertext" }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("encrypt_key_not_configured");
  });

  it("decrypts encrypted challenge envelope and echoes challenge when encryptKey configured", async () => {
    const ENCRYPT_KEY = "secret-key-1234";
    // Craft ciphertext using the same algorithm as the SDK's AESCipher:
    // AES-256-CBC, key = SHA-256(encryptKey), IV = first 16 bytes of payload,
    // payload = base64(IV || ciphertext).
    const crypto = await import("node:crypto");
    const plaintext = JSON.stringify({ type: "url_verification", challenge: "ch-enc", token: TOKEN });
    const key = crypto.createHash("sha256").update(ENCRYPT_KEY).digest();
    const iv = crypto.randomBytes(16);
    const enc = crypto.createCipheriv("aes-256-cbc", key, iv);
    const ct = Buffer.concat([enc.update(plaintext, "utf8"), enc.final()]);
    const envelope = Buffer.concat([iv, ct]).toString("base64");

    const port = await freePort();
    const server = startWebhookServer({
      port,
      verificationToken: TOKEN,
      encryptKey: ENCRYPT_KEY,
      handlers: { onMessage: vi.fn(), onCardAction: vi.fn() },
    });
    servers.push(server);
    await waitForListening(server);

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ encrypt: envelope }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { challenge: string };
    expect(json.challenge).toBe("ch-enc");
    // sanity: the manual ciphertext round-trips through the SDK decryptor
    expect(decryptFeishuEnvelope(ENCRYPT_KEY, envelope)).toEqual({
      type: "url_verification",
      challenge: "ch-enc",
      token: TOKEN,
    });
  });

  it("returns 400 on decrypt_failed when encryptKey is set but ciphertext is invalid", async () => {
    const port = await freePort();
    const server = startWebhookServer({
      port,
      encryptKey: "some-key",
      handlers: { onMessage: vi.fn(), onCardAction: vi.fn() },
    });
    servers.push(server);
    await waitForListening(server);

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ encrypt: "not-valid-base64-ciphertext" }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("decrypt_failed");
  });

  it("decrypts encrypted event envelope and dispatches to handler", async () => {
    const ENCRYPT_KEY = "event-key-5678";
    const crypto = await import("node:crypto");
    const key = crypto.createHash("sha256").update(ENCRYPT_KEY).digest();
    const iv = crypto.randomBytes(16);
    const event = {
      schema: "2.0",
      header: {
        event_id: "evt_enc",
        event_type: "im.message.receive_v1",
        token: TOKEN,
        app_id: "cli_x",
        create_time: "1700000002",
      },
      event: {
        sender: { sender_id: { open_id: "ou_enc", user_id: "u_enc" }, sender_type: "user" },
        message: {
          message_id: "om_enc",
          chat_id: "oc_enc",
          chat_type: "p2p",
          message_type: "text",
          content: JSON.stringify({ text: "encrypted-hello" }),
        },
      },
    };
    const plaintext = JSON.stringify(event);
    const enc = crypto.createCipheriv("aes-256-cbc", key, iv);
    const ct = Buffer.concat([enc.update(plaintext, "utf8"), enc.final()]);
    const envelope = Buffer.concat([iv, ct]).toString("base64");

    const onMessage = vi.fn().mockResolvedValue(undefined);
    const port = await freePort();
    const server = startWebhookServer({
      port,
      verificationToken: TOKEN,
      encryptKey: ENCRYPT_KEY,
      handlers: { onMessage, onCardAction: vi.fn() },
    });
    servers.push(server);
    await waitForListening(server);

    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ encrypt: envelope }),
    });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(onMessage).toHaveBeenCalledTimes(1);
    const arg = onMessage.mock.calls[0][0];
    expect(arg.chatId).toBe("oc_enc");
    expect(arg.text).toBe("encrypted-hello");
  });
});

function waitForListening(server: ServerHandle): Promise<void> {
  return new Promise((resolve) => {
    const i = setInterval(() => {
      if ((server as unknown as { listening?: boolean }).listening) {
        clearInterval(i);
        resolve();
      }
    }, 10);
  });
}

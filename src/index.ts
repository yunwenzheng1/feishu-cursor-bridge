import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createServer, type Server } from "node:http";
import { loadConfig } from "./config/loadConfig.js";
import { SessionStore } from "./session/store.js";
import { FeishuClient } from "./feishu/client.js";
import { CursorRunner } from "./cursor/runner.js";
import { Orchestrator } from "./orchestrator/orchestrator.js";
import { startWsTransport, type WsTransportHandle } from "./feishu/wsTransport.js";
import { startWebhookServer, type WebhookServerHandle } from "./feishu/webhookServer.js";
import { createAgentBoardUsageReporter } from "./usage/agentBoardClient.js";
import { createLogger } from "./logging.js";

const log = createLogger("main");

function parseConfigPath(argv: string[]): string {
  const idx = argv.indexOf("--config");
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  return "./config.yaml";
}

type HealthHandle = { close(): Promise<void> };

function startHealthServer(port: number, onHealth: () => object): HealthHandle {
  const server: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(onHealth()));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  server.listen(port);
  return {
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

async function main(): Promise<void> {
  const configPath = parseConfigPath(process.argv.slice(2));
  log.info("loading config", { path: configPath });

  const config = loadConfig(configPath);
  mkdirSync(dirname(config.sqlitePath), { recursive: true });

  const store = new SessionStore(config.sqlitePath);
  const recovered = store.recoverOrphanedRuns();
  if (recovered.sessions > 0 || recovered.runs > 0) {
    log.warn("recovered orphaned runs after restart", recovered);
  }
  const feishu = new FeishuClient({
    appId: config.feishu.appId,
    appSecret: config.feishu.appSecret,
  });
  const runner = new CursorRunner({
    apiKey: config.cursor.apiKey,
    model: config.cursor.model,
    settingSources: config.cursor.settingSources,
    runTimeoutMs: config.session.runTimeoutMinutes * 60_000,
    streamIdleTimeoutMs: config.session.streamIdleTimeoutMinutes * 60_000,
  });
  const usageReporter = createAgentBoardUsageReporter(config.agentBoard);
  if (usageReporter) {
    log.info("agentBoard usage reporter enabled", {
      url: config.agentBoard.url.replace(/\/$/, ""),
    });
  }
  const orchestrator = new Orchestrator({ config, store, feishu, runner, usageReporter });

  const handlers = {
    onMessage: (m: Parameters<Orchestrator["handleMessage"]>[0]) => orchestrator.handleMessage(m),
    onCardAction: (a: Parameters<Orchestrator["handleCardAction"]>[0]) =>
      orchestrator.handleCardAction(a),
  };

  const healthPayload = () => ({
    ok: true,
    transport: config.transport,
    ts: Date.now(),
  });

  let transportStop: (() => Promise<void>) | null = null;
  let healthHandle: HealthHandle | null = null;

  if (config.transport === "websocket") {
    const ws: WsTransportHandle = await startWsTransport({
      appId: config.feishu.appId,
      appSecret: config.feishu.appSecret,
      verificationToken: config.feishu.verificationToken,
      encryptKey: config.feishu.encryptKey,
      handlers,
    });
    transportStop = () => ws.stop();
    healthHandle = startHealthServer(config.feishu.httpPort, healthPayload);
    log.info("websocket transport started", { healthPort: config.feishu.httpPort });
  } else {
    const server: WebhookServerHandle = startWebhookServer({
      port: config.feishu.httpPort,
      verificationToken: config.feishu.verificationToken,
      encryptKey: config.feishu.encryptKey,
      handlers,
      onHealth: healthPayload,
    });
    transportStop = () => server.close();
    log.info("webhook transport started", { port: server.port });
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutdown requested", { signal });
    try {
      await orchestrator.shutdown();
      if (transportStop) await transportStop();
      if (healthHandle) await healthHandle.close();
      store.close();
      log.info("shutdown complete");
      process.exit(0);
    } catch (err) {
      log.error("shutdown failed", { err: String(err) });
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  log.info("feishu-cursor-bridge ready", { transport: config.transport });
}

main().catch((err) => {
  log.error("fatal", { err: String(err) });
  process.exit(1);
});

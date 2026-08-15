import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadConfig } from "../../src/config/loadConfig.js";

describe("loadConfig", () => {
  const dir = join(tmpdir(), `fcb-config-${Date.now()}`);
  beforeEach(() => mkdirSync(dir, { recursive: true }));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("interpolates env and parses projects", () => {
    process.env.FEISHU_APP_ID = "cli_test";
    process.env.FEISHU_APP_SECRET = "sec_test";
    process.env.CURSOR_API_KEY = "cursor_test";
    const path = join(dir, "config.yaml");
    writeFileSync(
      path,
      `
transport: websocket
feishu:
  appId: \${FEISHU_APP_ID}
  appSecret: \${FEISHU_APP_SECRET}
cursor:
  apiKey: \${CURSOR_API_KEY}
  model: composer-2.5
whitelist:
  - openId: ou_a
    name: Alice
workspace:
  cwd: D:/项目管理/工具
projects:
  - id: crm
    name: CRM
    cwd: D:/repos/crm
    description: demo
session:
  newTaskKeywords: ["新任务", "/new"]
  confirmTimeoutMinutes: 30
  maxParallelRuns: 3
progress:
  milestones: [started, files_changed, finished]
`
    );
    const cfg = loadConfig(path);
    expect(cfg.transport).toBe("websocket");
    expect(cfg.feishu.appId).toBe("cli_test");
    expect(cfg.workspace.cwd).toContain("工具");
    expect(cfg.projects[0].id).toBe("crm");
    expect(cfg.session.newTaskKeywords).toContain("新任务");
  });

  it("rejects empty whitelist", () => {
    process.env.FEISHU_APP_ID = "cli_test";
    process.env.FEISHU_APP_SECRET = "sec_test";
    process.env.CURSOR_API_KEY = "cursor_test";
    const path = join(dir, "bad.yaml");
    writeFileSync(
      path,
      `
transport: webhook
feishu:
  appId: \${FEISHU_APP_ID}
  appSecret: \${FEISHU_APP_SECRET}
  verificationToken: tok
  httpPort: 8765
cursor:
  apiKey: \${CURSOR_API_KEY}
  model: composer-2.5
whitelist: []
workspace:
  cwd: /tmp/ws
projects:
  - id: x
    name: X
    cwd: /tmp/x
session:
  newTaskKeywords: ["新任务"]
  confirmTimeoutMinutes: 30
  maxParallelRuns: 1
progress:
  milestones: [started, finished]
`
    );
    expect(() => loadConfig(path)).toThrow(/whitelist/i);
  });

  it("rejects webhook transport without verificationToken", () => {
    process.env.FEISHU_APP_ID = "cli_test";
    process.env.FEISHU_APP_SECRET = "sec_test";
    process.env.CURSOR_API_KEY = "cursor_test";
    const path = join(dir, "notoken.yaml");
    writeFileSync(
      path,
      `
transport: webhook
feishu:
  appId: \${FEISHU_APP_ID}
  appSecret: \${FEISHU_APP_SECRET}
  httpPort: 8765
cursor:
  apiKey: \${CURSOR_API_KEY}
  model: composer-2.5
whitelist:
  - openId: ou_a
workspace:
  cwd: /tmp/ws
projects:
  - id: x
    name: X
    cwd: /tmp/x
session:
  newTaskKeywords: ["新任务"]
  confirmTimeoutMinutes: 30
  maxParallelRuns: 1
progress:
  milestones: [started, finished]`
    );
    expect(() => loadConfig(path)).toThrow(/verificationToken/i);
  });
});

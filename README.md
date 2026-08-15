# Feishu Cursor Bridge

在飞书群聊中 @ 机器人，用自然语言下达任务。默认在配置的本地工作区（`workspace.cwd`）运行 Cursor Agent，并用本机 MCP/技能完成排查、查库、改代码、发布测试制品等。仅当话术命中危险词时才会弹出确认卡片。

## 前置条件

- **Node.js** ≥ 22.13
- **Cursor API Key**：在 [Cursor 控制台](https://cursor.com/settings) 获取，写入环境变量 `CURSOR_API_KEY`
- **飞书企业自建应用**：在 [飞书开放平台](https://open.feishu.cn/app) 创建，获取 `App ID` / `App Secret`

复制环境变量模板并填写：

```bash
cp .env.example .env
# 编辑 .env：FEISHU_APP_ID、FEISHU_APP_SECRET、CURSOR_API_KEY
```

复制配置模板并填写项目与白名单：

```bash
cp config.example.yaml config.yaml
# 编辑 config.yaml
```

## 飞书应用配置

### 权限（API 权限管理）

| 权限 | 用途 |
|------|------|
| 接收消息 `im:message` | 接收群聊 @ 消息 |
| 以应用身份发消息 `im:message:send_as_bot` | 回复文本与卡片 |
| 获取用户 userid `contact:user.employee_id:readonly` | 白名单按 `employeeId` 匹配时需要 |

发布版本后，将机器人添加到目标群聊。

### 事件订阅

必须订阅以下事件（消息与卡片回调均需可用）：

| 事件 | 说明 |
|------|------|
| `im.message.receive_v1` | 接收用户消息 |
| `card.action.trigger` | 项目选择、确认/取消等卡片交互 |

### 长连接 vs Webhook

`config.yaml` 中 `transport` 必须与飞书控制台「事件订阅」方式一致：

| `transport` | 飞书控制台 | 说明 |
|-------------|-----------|------|
| `websocket` | **使用长连接接收事件** | 无需公网 URL；本服务另在 `feishu.httpPort`（默认 8765）提供 `/health` |
| `webhook` | **将事件发送至开发者服务器** | 需公网可访问的 `http(s)://<host>:<port>/webhook`；`/health` 同端口 |

**Webhook 额外配置**（在 `config.yaml` 的 `feishu` 段）：

- `verificationToken`：与控制台「Verification Token」一致
- `encryptKey`：若控制台启用了「Encrypt Key」，必须配置；否则加密事件无法解密

## 配置说明

### 白名单 `whitelist`

仅白名单内用户可使用机器人。每条记录至少填写 `openId` 或 `employeeId` 之一：

```yaml
whitelist:
  - openId: ou_xxxxxxxx
    name: 张三
  - employeeId: "123456"
    name: 李四
```

非白名单用户会收到「抱歉，您没有使用权限」。

### 项目 `projects`

定义可选择的本地代码仓库：

```yaml
projects:
  - id: crm
    name: CRM
    cwd: D:/repos/crm
    description: 客户与商机
```

`cwd` 必须是本机存在的目录，Cursor Agent 将在该目录下运行。

### 其他常用项

```yaml
session:
  newTaskKeywords: ["新任务", "/new"]   # 触发新任务，不复用已有 agent
  confirmTimeoutMinutes: 30              # 确认卡片超时（分钟）
  maxParallelRuns: 3                     # 最大并发 Cursor 运行数

sqlitePath: ./data/bridge.sqlite         # 会话与运行日志数据库
```

## 启动

```bash
npm install
npm run dev -- --config ./config.yaml
```

生产环境：

```bash
npm start -- --config ./config.yaml
```

健康检查：

```bash
curl http://127.0.0.1:8765/health
# {"ok":true,"transport":"websocket","ts":...}
```

### Windows 开机自启

需要登录后自动拉起 bridge 时，见 [Windows 开机自启与管理命令](./docs/windows-autostart.md)（计划任务注册、启用/停用、健康检查、卸载等）。

### Agent Board 用量上报

飞书任务结束后自动上报当次 token，见 [Agent Board 用量上报](./docs/agent-board-usage.md)。Cursor IDE 全量账单同步见 [`../token_budget`](../token_budget/README.md)。

## 示例对话流

1. 在群聊中 **@机器人** 直接说要做什么，例如：「帮我看看 cmdb-deploy MCP 做完了吗」
2. 普通排查/提问会立刻在 `workspace.cwd` 启动 Cursor，并回进度与摘要
3. 若话术含危险词（发布、删库、drop、push 等）→ 先确认卡片，发起人点确认后再执行
4. 同一线程继续发消息 → **续聊**；发送「新任务」或 `/new` → 开启新会话

## 安全说明

- **白名单**：仅 `whitelist` 中的 `openId` / `employeeId` 可发起任务；其他人一律拒绝
- **危险确认**：仅命中 `confirm.dangerKeywords` 时需要确认；他人点击确认会被拒绝（「无确认权限」）
- **并发限制**：超过 `maxParallelRuns` 时新确认会被拒绝
- **确认超时**：`confirmTimeoutMinutes` 内未确认则 pending 记录过期，需重新发起
- **密钥**：`App Secret`、`CURSOR_API_KEY` 等敏感信息请通过 `.env` 注入，勿提交到版本库

## 手动验收清单

部署后建议逐项验证（不阻塞合并）：

- [ ] **websocket**：@ → 选项目 → 确认 → 收到摘要
- [ ] **webhook**：同上流程
- [ ] **续聊**：同线程继续提问，agent 上下文保留
- [ ] **新任务**：发送「新任务」或 `/new` 后开启新 run
- [ ] **非白名单**：未授权用户收到拒绝提示，无项目列表泄露

## 开发

```bash
npm test          # 运行全部单元测试
npm run test:watch
```

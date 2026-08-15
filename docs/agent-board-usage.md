# Agent Board 用量上报

将 Cursor token 用量写入 [work.znlh.work](https://work.znlh.work) 的 `/api/usage/report`。

**重要：** `models` 必须是 `模型名 -> 费用数字`。若写成嵌套对象（含 `cost_usd`/`messages`/…），`/budget` 会 React #31 白屏。

## 1. 飞书任务自动上报（bridge 内置）

每次飞书触发的 Cursor run 结束后，从 stream 汇总当次 token，累加到本地日表后上报。

```yaml
agentBoard:
  enabled: true
  url: ${AGENT_BOARD_URL}
  apiKey: ${AGENT_BOARD_API_KEY}
  clientId: ${AGENT_BOARD_CLIENT_ID}
```

## 2. Cursor IDE 全量账单同步

已拆到独立目录 [`../token_budget`](../token_budget/README.md)（定时任务 / 手动脚本）。

## 关系说明

| 来源 | 机制 | 覆盖范围 |
|------|------|----------|
| 飞书 @ 机器人 | bridge 每次 run 结束上报 | 仅 bridge 触发的 run |
| Cursor IDE | `token_budget` 定时/手动账单同步 | 本机 Cursor 账号当月全量 |

两者写入同一 Agent Board 客户端；**IDE 全量同步会按天覆盖**当日账单（更完整），适合作为 IDE 用量的权威来源。

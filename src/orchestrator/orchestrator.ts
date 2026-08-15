import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { createLogger } from "../logging.js";
import { isWhitelisted } from "../auth/whitelist.js";
import { buildThreadKey } from "../session/threadKey.js";
import { reduceSession, WORKSPACE_PROJECT_ID } from "../session/stateMachine.js";
import { isNewTask, stripBotMention } from "../session/keywords.js";
import { matchDangerRules, needsDangerConfirm } from "../session/danger.js";
import { buildAgentPrompt } from "../cursor/prompt.js";
import { existsSync } from "node:fs";
import { buildProjectPickerCard, buildConfirmCard, buildResultCard } from "../feishu/cards.js";
import {
  appendAttachmentPathsToText,
  downloadAttachments,
  type AttachmentDownloader,
} from "../feishu/attachments.js";
import type { CardAction, IncomingMessage, ProjectOption } from "../feishu/types.js";
import type { PendingConfirm, SessionRecord } from "../session/types.js";
import type { SessionStore } from "../session/store.js";
import type { AppConfig } from "../config/types.js";
import type { Milestone } from "../cursor/milestones.js";
import { isCursorTransientFailure } from "../cursor/runner.js";
import type { AgentBoardUsageReporter } from "../usage/agentBoardClient.js";
import type { RunTokenUsage } from "../usage/types.js";

const log = createLogger("orchestrator");

export type FeishuClientLike = {
  replyText: (chatId: string, text: string, rootId?: string | null) => Promise<void>;
  sendCard: (chatId: string, card: object, rootId?: string | null) => Promise<void>;
  downloadMessageResource?: AttachmentDownloader["downloadMessageResource"];
};

export type RunnerLike = {
  run(opts: {
    cwd: string;
    prompt: string;
    mode: "new" | "resume";
    agentId?: string | null;
    onMilestone: (m: Milestone) => Promise<void>;
  }): Promise<{
    agentId: string;
    runId: string;
    status: string;
    summary: string;
    usage?: RunTokenUsage | null;
  }>;
  release?(agentId: string): Promise<void>;
  disposeAll?(): Promise<void>;
};

export type OrchestratorDeps = {
  config: AppConfig;
  store: SessionStore;
  feishu: FeishuClientLike;
  runner: RunnerLike;
  usageReporter?: AgentBoardUsageReporter | null;
};

const REFUSE_TEXT = "抱歉，您没有使用权限，请联系管理员开通。";
const REJECT_BUSY_TEXT = "当前并发任务已满，请稍后再试。";

export class Orchestrator {
  private cfg: AppConfig;
  private store: SessionStore;
  private feishu: FeishuClientLike;
  private runner: RunnerLike;
  private usageReporter: AgentBoardUsageReporter | null;
  private inFlight = new Map<string, Promise<void>>();
  private acceptNew = true;
  private timer: NodeJS.Timeout | null = null;

  constructor(deps: OrchestratorDeps) {
    this.cfg = deps.config;
    this.store = deps.store;
    this.feishu = deps.feishu;
    this.runner = deps.runner;
    this.usageReporter = deps.usageReporter ?? null;
    this.startConfirmExpiryTimer();
  }

  async handleMessage(m: IncomingMessage): Promise<void> {
    if (!isWhitelisted(this.cfg.whitelist, { openId: m.openId, employeeId: m.employeeId })) {
      log.warn("whitelist reject", {
        openId: m.openId,
        employeeId: m.employeeId ?? null,
        allowedOpenIds: this.cfg.whitelist.map((e) => e.openId).filter(Boolean),
      });
      await this.feishu.replyText(m.chatId, REFUSE_TEXT, m.rootId);
      return;
    }

    const threadKey = buildThreadKey(m.chatId, m.rootId);
    const now = Date.now();
    // Only reply into a Feishu topic when the user message is already inside one
    // (root_id present). Using messageId + reply_in_thread would create a new
    // topic for every top-level @, which is poor UX in group chats.
    const replyRoot = m.rootId;
    const existing = this.store.getSession(threadKey);
    const session: SessionRecord = existing
      ? { ...existing, rootMessageId: replyRoot, chatId: m.chatId }
      : {
          threadKey,
          chatId: m.chatId,
          rootMessageId: replyRoot,
          projectId: null,
          agentId: null,
          status: "idle",
          requesterOpenId: null,
          draftPrompt: null,
          updatedAt: now,
        };

    const textBare = stripBotMention(m.text);
    let text = textBare;
    if (m.attachments?.length && this.feishu.downloadMessageResource) {
      const baseDir = join(dirname(this.cfg.sqlitePath), "attachments");
      const downloaded = await downloadAttachments({
        feishu: {
          downloadMessageResource: this.feishu.downloadMessageResource.bind(this.feishu),
        },
        messageId: m.messageId,
        attachments: m.attachments,
        baseDir,
      });
      text = appendAttachmentPathsToText(textBare, downloaded);
      if (downloaded.length) {
        log.info("attachments downloaded", {
          messageId: m.messageId,
          count: downloaded.length,
          paths: downloaded.map((d) => d.localPath),
        });
      }
    } else if (m.attachments?.length) {
      const lines = m.attachments.map((a) =>
        a.kind === "image"
          ? `- 图片 key=${a.key}（未下载）`
          : `- 文件${a.fileName ? `(${a.fileName})` : ""} key=${a.key}（未下载）`,
      );
      text = `${textBare || "用户发送了附件"}\n\n【附件未下载】\n${lines.join("\n")}`;
    }
    if (!text.trim() && m.attachments?.length) {
      text = `用户发送了附件，但未能落地到本地。keys: ${m.attachments.map((a) => a.key).join(", ")}`;
    }
    const newTask = isNewTask(text, this.cfg.session.newTaskKeywords);
    if (newTask && session.agentId) {
      void this.runner.release?.(session.agentId).catch((err) => {
        log.warn("release previous agent failed", { agentId: session.agentId, err: String(err) });
      });
    }
    const danger = matchDangerRules(text, this.cfg.confirm);
    const matchedKeywords = danger.keywords;
    const matchedCategories = danger.categories;

    const { session: next, effects } = reduceSession({
      session,
      now,
      event: {
        type: "user_message",
        text,
        openId: m.openId,
        isNewTask: newTask,
        hasBoundProject: session.projectId !== null,
        needsConfirm: needsDangerConfirm(danger),
        matchedKeywords,
        matchedCategories,
      },
    });

    // Note: a user_message event can never transition a session into the
    // "running" state (see stateMachine.ts), so a maxParallelRuns guard here
    // would be dead code. Concurrency is enforced at confirm time instead.

    const withRoot: SessionRecord = { ...next, rootMessageId: replyRoot };
    this.store.upsertSession(withRoot);
    await this.executeEffects(effects, withRoot, replyRoot);
  }

  async handleCardAction(a: CardAction): Promise<void> {
    if (!isWhitelisted(this.cfg.whitelist, { openId: a.openId })) {
      await this.feishu.replyText(a.threadKey.split(":")[0] ?? a.threadKey, REFUSE_TEXT);
      return;
    }

    const session = this.store.getSession(a.threadKey);
    if (!session) {
      log.warn("card action for unknown session", { threadKey: a.threadKey, action: a.action });
      return;
    }
    const now = Date.now();

    if (a.action === "select_project" || a.action === "switch_project") {
      // S3: only the original requester may drive the project picker.
      if (session.requesterOpenId && session.requesterOpenId !== a.openId) {
        await this.feishu.replyText(session.chatId, "无切换权限", session.rootMessageId);
        return;
      }
      // S1: switch_project (and select_project without a projectId) intentionally
      // re-opens the project picker instead of being a silent no-op.
      if (!a.projectId) {
        // Invalidate any pending confirm for this thread so a later (stale)
        // confirm click cannot start a run against the old project.
        this.store.deletePendingConfirmsByThread(session.threadKey);
        const next: SessionRecord = {
          ...session,
          status: "await_project",
          updatedAt: now,
        };
        this.store.upsertSession(next);
        const card = buildProjectPickerCard(
          this.cfg.projects as ProjectOption[],
          session.threadKey,
        );
        await this.feishu.sendCard(session.chatId, card, session.rootMessageId);
        return;
      }
      const { session: next, effects } = reduceSession({
        session,
        now,
        event: { type: "project_selected", projectId: a.projectId, openId: a.openId },
      });
      this.store.upsertSession(next);
      await this.executeEffects(effects, next, session.rootMessageId);
      return;
    }

    if (a.action === "confirm") {
      if (!a.token) return;
      const pending = this.store.getPendingConfirm(a.token);
      if (!pending || pending.openId !== a.openId) {
        await this.feishu.replyText(session.chatId, "无确认权限", session.rootMessageId);
        return;
      }
      const { session: next, effects } = reduceSession({
        session,
        now,
        event: { type: "confirm", openId: a.openId },
      });
      if (next.status === "running" && this.store.countRunning() >= this.cfg.session.maxParallelRuns) {
        await this.feishu.replyText(session.chatId, REJECT_BUSY_TEXT, session.rootMessageId);
        return;
      }
      this.store.upsertSession(next);
      await this.executeEffects(effects, next, session.rootMessageId);
      if (next.status === "running") {
        this.store.deletePendingConfirm(a.token);
        void this.executeRun(next, pending);
      }
      return;
    }

    if (a.action === "cancel") {
      const pending = a.token ? this.store.getPendingConfirm(a.token) : null;

      // Someone else's card.
      if (pending && pending.openId !== a.openId) {
        await this.feishu.replyText(session.chatId, "无取消权限", session.rootMessageId);
        return;
      }

      // Token already consumed / expired: treat as idempotent cancel for the requester.
      if (!pending) {
        if (session.requesterOpenId && session.requesterOpenId !== a.openId) {
          await this.feishu.replyText(session.chatId, "无取消权限", session.rootMessageId);
          return;
        }
        if (session.status === "await_confirm") {
          const { session: next, effects } = reduceSession({
            session,
            now,
            event: { type: "cancel", openId: a.openId },
          });
          this.store.upsertSession(next);
          await this.executeEffects(effects, next, session.rootMessageId);
          return;
        }
        await this.feishu.replyText(
          session.chatId,
          "任务已取消，无需再次操作",
          session.rootMessageId,
        );
        return;
      }

      const { session: next, effects } = reduceSession({
        session,
        now,
        event: { type: "cancel", openId: a.openId },
      });
      this.store.upsertSession(next);
      this.store.deletePendingConfirm(a.token!);
      await this.executeEffects(effects, next, session.rootMessageId);
      return;
    }
  }

  private async executeEffects(
    effects: ReturnType<typeof reduceSession>["effects"],
    session: SessionRecord,
    rootId: string | null,
  ): Promise<void> {
    for (const e of effects) {
      if (e.type === "send_text") {
        await this.feishu.replyText(session.chatId, e.text, rootId);
      } else if (e.type === "send_project_card") {
        const card = buildProjectPickerCard(this.cfg.projects as ProjectOption[], session.threadKey);
        await this.feishu.sendCard(session.chatId, card, rootId);
      } else if (e.type === "send_confirm_card") {
        const token = randomUUID();
        const now = Date.now();
        const pending: PendingConfirm = {
          token,
          threadKey: session.threadKey,
          openId: session.requesterOpenId ?? "",
          projectId: e.projectId || WORKSPACE_PROJECT_ID,
          prompt: e.prompt,
          mode: e.mode,
          expiresAt: now + this.cfg.session.confirmTimeoutMinutes * 60_000,
          createdAt: now,
        };
        this.store.savePendingConfirm(pending);
        const card = buildConfirmCard({
          token,
          projectName: "本地工作区",
          cwd: this.cfg.workspace.cwd,
          prompt: e.prompt,
          mode: e.mode,
          threadKey: session.threadKey,
          riskCategories: e.matchedCategories?.map((c) => c.label),
          matchedKeywords: e.matchedKeywords,
        });
        await this.feishu.sendCard(session.chatId, card, rootId);
      } else if (e.type === "start_run") {
        if (this.store.countRunning() > this.cfg.session.maxParallelRuns) {
          await this.feishu.replyText(session.chatId, REJECT_BUSY_TEXT, rootId);
          this.store.setStatus(session.threadKey, "idle");
          return;
        }
        const pending: PendingConfirm = {
          token: randomUUID(),
          threadKey: session.threadKey,
          openId: session.requesterOpenId ?? "",
          projectId: WORKSPACE_PROJECT_ID,
          prompt: e.prompt,
          mode: e.mode,
          expiresAt: Date.now() + this.cfg.session.confirmTimeoutMinutes * 60_000,
          createdAt: Date.now(),
        };
        void this.executeRun(session, pending);
      } else if (e.type === "reject") {
        await this.feishu.replyText(session.chatId, e.text, rootId);
      }
    }
  }

  private executeRun(session: SessionRecord, pending: PendingConfirm): void {
    let p!: Promise<void>;
    p = (async () => {
      if (!this.acceptNew) return;
      const cwd = this.cfg.workspace.cwd;
      if (!existsSync(cwd)) {
        log.error("workspace cwd missing", { cwd });
        await this.feishu.replyText(session.chatId, `工作区路径不存在：${cwd}`, session.rootMessageId);
        const freshMissing = this.store.getSession(session.threadKey);
        if (freshMissing) {
          const { session: finished } = reduceSession({
            session: freshMissing,
            now: Date.now(),
            event: { type: "run_finished" },
          });
          this.store.upsertSession(finished);
        }
        return;
      }
      const prompt = buildAgentPrompt(this.cfg.agent.systemPrompt, pending.prompt);
      const enabled = new Set(this.cfg.progress.milestones);
      let runId = "run-" + randomUUID();
      let agentId = pending.mode === "resume" ? session.agentId : null;

      try {
        const result = await this.runner.run({
          cwd,
          prompt,
          mode: pending.mode,
          agentId,
          onMilestone: async (m) => {
            if (m.type === "started") {
              runId = m.runId;
              agentId = m.agentId;
              // Single insert at run start; started_at is preserved on conflict.
              this.store.insertRunLog({
                runId,
                agentId,
                threadKey: session.threadKey,
                projectId: pending.projectId,
                startedAt: Date.now(),
              });
              if (enabled.has("started")) {
                await this.feishu.replyText(
                  session.chatId,
                  `任务已开始 (run ${runId})`,
                  session.rootMessageId,
                );
              }
            } else if (m.type === "progress") {
              if (enabled.has("progress")) {
                await this.feishu.replyText(
                  session.chatId,
                  m.text,
                  session.rootMessageId,
                );
              }
            } else if (m.type === "files_changed") {
              if (enabled.has("files_changed")) {
                const files = m.files.join("\n");
                await this.feishu.replyText(
                  session.chatId,
                  `已修改文件：\n${files}`,
                  session.rootMessageId,
                );
              }
            } else if (m.type === "finished") {
              // Update-only: never clobber started_at.
              this.store.updateRunLog(runId, {
                agentId,
                finishedAt: Date.now(),
                status: m.status === "retrying" ? "error" : m.status,
                summary: m.summary,
              });
              if (enabled.has("finished") || m.status === "retrying") {
                await this.feishu.sendCard(
                  session.chatId,
                  buildResultCard({
                    status: m.status,
                    summary: m.summary || m.status,
                    runId,
                  }),
                  session.rootMessageId,
                );
              }
            }
          },
        });

        agentId = result.agentId;
        // Auth failures leave a poisoned agent id; clear so the next Feishu
        // confirm uses 新任务 instead of 续聊 into the same broken session.
        if (isCursorTransientFailure(result.status, result.summary)) {
          this.store.clearAgent(session.threadKey);
        } else {
          this.store.bindAgent(session.threadKey, agentId);
        }
        // Final update — fills in status/summary if the runner finished without
        // emitting a "finished" milestone. Does not touch started_at.
        this.store.updateRunLog(result.runId, {
          agentId: result.agentId,
          finishedAt: Date.now(),
          status: result.status,
          summary: result.summary,
        });

        if (result.usage && this.usageReporter) {
          try {
            const day = this.store.usageDays.addRun(result.usage, 0);
            void this.usageReporter
              .reportRunUsage({
                usage: result.usage,
                runId: result.runId,
                day,
              })
              .catch((err) => {
                log.warn("usage report rejected", {
                  runId: result.runId,
                  err: String(err),
                });
              });
          } catch (err) {
            log.warn("usage accumulate failed", {
              runId: result.runId,
              err: String(err),
            });
          }
        } else if (result.usage && !this.usageReporter) {
          log.info("usage captured but reporter disabled", {
            runId: result.runId,
            totalTokens: result.usage.totalTokens,
            model: result.usage.model,
          });
        }

        const fresh = this.store.getSession(session.threadKey);
        if (fresh) {
          const { session: finished } = reduceSession({
            session: fresh,
            now: Date.now(),
            event: { type: "run_finished" },
          });
          this.store.upsertSession(finished);
        }
      } catch (err) {
        // Log full error details locally; send only a generic message to Feishu
        // so SDK internals / stack traces are not leaked into chat.
        log.error("executeRun failed", { threadKey: session.threadKey, err: String(err), stack: err instanceof Error ? err.stack : undefined });
        const logRow = this.store.getRunLog(runId);
        if (logRow && logRow.finishedAt == null) {
          this.store.updateRunLog(runId, {
            finishedAt: Date.now(),
            status: "error",
            summary: String(err).slice(0, 500),
          });
        }
        const fresh = this.store.getSession(session.threadKey);
        if (fresh && fresh.status === "running") {
          const { session: finished } = reduceSession({
            session: fresh,
            now: Date.now(),
            event: { type: "run_finished" },
          });
          this.store.upsertSession(finished);
          await this.feishu
            .replyText(session.chatId, "执行失败，请查看本机日志", session.rootMessageId)
            .catch(() => {});
        }
      } finally {
        // Safety net: stream hang / unexpected exit must never leave DB as
        // running + finished_at=null (that is what causes 「进行中，请稍候」 forever).
        const logRow = this.store.getRunLog(runId);
        if (logRow && logRow.finishedAt == null) {
          this.store.updateRunLog(runId, {
            finishedAt: Date.now(),
            status: "error",
            summary: "run ended without finished milestone",
          });
        }
        if (this.inFlight.get(session.threadKey) === p) {
          const fresh = this.store.getSession(session.threadKey);
          if (fresh?.status === "running") {
            const { session: finished } = reduceSession({
              session: fresh,
              now: Date.now(),
              event: { type: "run_finished" },
            });
            this.store.upsertSession(finished);
            log.warn("session force-idle after run", { threadKey: session.threadKey, runId });
          }
        }
      }
    })();
    this.inFlight.set(session.threadKey, p);
    p.finally(() => {
      if (this.inFlight.get(session.threadKey) === p) this.inFlight.delete(session.threadKey);
    });
  }

  async awaitInFlight(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight.values()]);
    }
  }

  private startConfirmExpiryTimer(): void {
    const intervalMs = Math.max(60_000, this.cfg.session.confirmTimeoutMinutes * 60_000);
    this.timer = setInterval(() => this.expireConfirms(), intervalMs);
    if (typeof this.timer.unref === "function") this.timer.unref();
  }

  expireConfirms(now = Date.now()): number {
    const expired = this.store.pullExpiredConfirms(now);
    if (expired.length === 0) return 0;
    for (const p of expired) {
      const s = this.store.getSession(p.threadKey);
      if (s && s.status === "await_confirm") {
        this.store.setStatus(p.threadKey, "idle");
        void this.feishu
          .replyText(s.chatId, "确认已超时，请重新发起任务", s.rootMessageId)
          .catch(() => {});
      }
    }
    log.info("expired pending confirms", { count: expired.length });
    return expired.length;
  }

  async shutdown(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.acceptNew = false;
    await this.awaitInFlight();
    this.inFlight.clear();
    if (this.runner.disposeAll) await this.runner.disposeAll();
  }
}

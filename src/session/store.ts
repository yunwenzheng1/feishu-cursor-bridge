import Database from "better-sqlite3";
import type {
  PendingConfirm,
  RunLogEntry,
  SessionRecord,
  SessionStatus,
} from "./types.js";
import { UsageDayStore } from "../usage/usageDayStore.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  thread_key TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  root_message_id TEXT,
  project_id TEXT,
  agent_id TEXT,
  status TEXT NOT NULL,
  requester_open_id TEXT,
  draft_prompt TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_confirms (
  token TEXT PRIMARY KEY,
  thread_key TEXT NOT NULL,
  open_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS run_log (
  run_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  project_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT,
  summary TEXT
);
`;

type SessionRow = {
  thread_key: string;
  chat_id: string;
  root_message_id: string | null;
  project_id: string | null;
  agent_id: string | null;
  status: SessionStatus;
  requester_open_id: string | null;
  draft_prompt: string | null;
  updated_at: number;
};

type PendingConfirmRow = {
  token: string;
  thread_key: string;
  open_id: string;
  project_id: string;
  prompt: string;
  mode: "new" | "resume";
  expires_at: number;
  created_at: number;
};

function rowToSession(row: SessionRow): SessionRecord {
  return {
    threadKey: row.thread_key,
    chatId: row.chat_id,
    rootMessageId: row.root_message_id,
    projectId: row.project_id,
    agentId: row.agent_id,
    status: row.status,
    requesterOpenId: row.requester_open_id,
    draftPrompt: row.draft_prompt,
    updatedAt: row.updated_at,
  };
}

function rowToPendingConfirm(row: PendingConfirmRow): PendingConfirm {
  return {
    token: row.token,
    threadKey: row.thread_key,
    openId: row.open_id,
    projectId: row.project_id,
    prompt: row.prompt,
    mode: row.mode,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

export class SessionStore {
  private db: Database.Database;
  readonly usageDays: UsageDayStore;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.exec(SCHEMA);
    this.usageDays = new UsageDayStore(this.db);
  }

  getSession(threadKey: string): SessionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE thread_key = ?")
      .get(threadKey) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  upsertSession(record: SessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO sessions (
          thread_key, chat_id, root_message_id, project_id, agent_id,
          status, requester_open_id, draft_prompt, updated_at
        ) VALUES (
          @thread_key, @chat_id, @root_message_id, @project_id, @agent_id,
          @status, @requester_open_id, @draft_prompt, @updated_at
        )
        ON CONFLICT(thread_key) DO UPDATE SET
          chat_id = excluded.chat_id,
          root_message_id = excluded.root_message_id,
          project_id = excluded.project_id,
          agent_id = excluded.agent_id,
          status = excluded.status,
          requester_open_id = excluded.requester_open_id,
          draft_prompt = excluded.draft_prompt,
          updated_at = excluded.updated_at`,
      )
      .run({
        thread_key: record.threadKey,
        chat_id: record.chatId,
        root_message_id: record.rootMessageId,
        project_id: record.projectId,
        agent_id: record.agentId,
        status: record.status,
        requester_open_id: record.requesterOpenId,
        draft_prompt: record.draftPrompt,
        updated_at: record.updatedAt,
      });
  }

  setStatus(threadKey: string, status: SessionStatus): void {
    this.db
      .prepare(
        "UPDATE sessions SET status = ?, updated_at = ? WHERE thread_key = ?",
      )
      .run(status, Date.now(), threadKey);
  }

  bindAgent(threadKey: string, agentId: string): void {
    this.db
      .prepare(
        "UPDATE sessions SET agent_id = ?, updated_at = ? WHERE thread_key = ?",
      )
      .run(agentId, Date.now(), threadKey);
  }

  clearAgent(threadKey: string): void {
    this.db
      .prepare(
        "UPDATE sessions SET agent_id = NULL, updated_at = ? WHERE thread_key = ?",
      )
      .run(Date.now(), threadKey);
  }

  savePendingConfirm(p: PendingConfirm): void {
    this.db
      .prepare(
        `INSERT INTO pending_confirms (
          token, thread_key, open_id, project_id, prompt, mode, expires_at, created_at
        ) VALUES (
          @token, @thread_key, @open_id, @project_id, @prompt, @mode, @expires_at, @created_at
        )
        ON CONFLICT(token) DO UPDATE SET
          thread_key = excluded.thread_key,
          open_id = excluded.open_id,
          project_id = excluded.project_id,
          prompt = excluded.prompt,
          mode = excluded.mode,
          expires_at = excluded.expires_at,
          created_at = excluded.created_at`,
      )
      .run({
        token: p.token,
        thread_key: p.threadKey,
        open_id: p.openId,
        project_id: p.projectId,
        prompt: p.prompt,
        mode: p.mode,
        expires_at: p.expiresAt,
        created_at: p.createdAt,
      });
  }

  getPendingConfirm(token: string): PendingConfirm | null {
    const row = this.db
      .prepare("SELECT * FROM pending_confirms WHERE token = ?")
      .get(token) as PendingConfirmRow | undefined;
    return row ? rowToPendingConfirm(row) : null;
  }

  deletePendingConfirm(token: string): void {
    this.db
      .prepare("DELETE FROM pending_confirms WHERE token = ?")
      .run(token);
  }

  pullExpiredConfirms(nowMs: number): PendingConfirm[] {
    const rows = this.db
      .prepare("SELECT * FROM pending_confirms WHERE expires_at < ?")
      .all(nowMs) as PendingConfirmRow[];
    if (rows.length === 0) return [];
    this.db
      .prepare("DELETE FROM pending_confirms WHERE expires_at < ?")
      .run(nowMs);
    return rows.map(rowToPendingConfirm);
  }

  expireConfirms(nowMs: number): number {
    return this.pullExpiredConfirms(nowMs).length;
  }

  countRunning(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM sessions WHERE status = 'running'")
      .get() as { count: number };
    return row.count;
  }

  /**
   * After process restart, in-memory executeRun is gone but SQLite may still
   * show status=running / unfinished run_log. That permanently blocks Feishu
   * with 「进行中，请稍候」. Call once at boot to clear orphans.
   */
  recoverOrphanedRuns(nowMs: number = Date.now()): {
    sessions: number;
    runs: number;
  } {
    const runs = this.db
      .prepare(
        `UPDATE run_log
         SET finished_at = ?, status = ?, summary = ?
         WHERE finished_at IS NULL`,
      )
      .run(
        nowMs,
        "error",
        "orphaned: bridge restarted while run was in-flight",
      );
    const sessions = this.db
      .prepare(
        `UPDATE sessions
         SET status = 'idle', draft_prompt = NULL, updated_at = ?
         WHERE status = 'running'`,
      )
      .run(nowMs);
    return { sessions: sessions.changes, runs: runs.changes };
  }

  insertRunLog(entry: RunLogEntry): void {
    // Insert-only at run start. ON CONFLICT DO NOTHING preserves the original
    // started_at/agent_id — later updates must go through updateRunLog so the
    // start time is never clobbered by a late insert.
    this.db
      .prepare(
        `INSERT INTO run_log (
          run_id, agent_id, thread_key, project_id, started_at, finished_at, status, summary
        ) VALUES (
          @run_id, @agent_id, @thread_key, @project_id, @started_at, @finished_at, @status, @summary
        )
        ON CONFLICT(run_id) DO NOTHING`,
      )
      .run({
        run_id: entry.runId,
        agent_id: entry.agentId,
        thread_key: entry.threadKey,
        project_id: entry.projectId,
        started_at: entry.startedAt,
        finished_at: entry.finishedAt ?? null,
        status: entry.status ?? null,
        summary: entry.summary ?? null,
      });
  }

  updateRunLog(
    runId: string,
    patch: { agentId?: string | null; finishedAt?: number; status?: string; summary?: string },
  ): void {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.agentId !== undefined && patch.agentId !== null) {
      sets.push("agent_id = ?");
      params.push(patch.agentId);
    }
    if (patch.finishedAt !== undefined) {
      sets.push("finished_at = ?");
      params.push(patch.finishedAt);
    }
    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.summary !== undefined) {
      sets.push("summary = ?");
      params.push(patch.summary);
    }
    if (sets.length === 0) return;
    params.push(runId);
    this.db
      .prepare(`UPDATE run_log SET ${sets.join(", ")} WHERE run_id = ?`)
      .run(...params);
  }

  deletePendingConfirmsByThread(threadKey: string): number {
    const info = this.db
      .prepare("DELETE FROM pending_confirms WHERE thread_key = ?")
      .run(threadKey);
    return info.changes;
  }

  getRunLog(runId: string): {
    runId: string;
    agentId: string;
    threadKey: string;
    projectId: string;
    startedAt: number;
    finishedAt: number | null;
    status: string | null;
    summary: string | null;
  } | null {
    const row = this.db
      .prepare("SELECT * FROM run_log WHERE run_id = ?")
      .get(runId) as
      | {
          run_id: string;
          agent_id: string;
          thread_key: string;
          project_id: string;
          started_at: number;
          finished_at: number | null;
          status: string | null;
          summary: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      runId: row.run_id,
      agentId: row.agent_id,
      threadKey: row.thread_key,
      projectId: row.project_id,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      summary: row.summary,
    };
  }

  close(): void {
    this.db.close();
  }
}

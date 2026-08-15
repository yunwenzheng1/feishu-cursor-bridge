export type SessionStatus =
  | "idle"
  | "await_project"
  | "await_task"
  | "await_confirm"
  | "running";

export type SessionRecord = {
  threadKey: string;
  chatId: string;
  rootMessageId: string | null;
  projectId: string | null;
  agentId: string | null;
  status: SessionStatus;
  requesterOpenId: string | null;
  draftPrompt: string | null;
  updatedAt: number;
};

export type PendingConfirm = {
  token: string;
  threadKey: string;
  openId: string;
  projectId: string;
  prompt: string;
  mode: "new" | "resume";
  expiresAt: number;
  createdAt: number;
};

export type RunLogEntry = {
  runId: string;
  agentId: string;
  threadKey: string;
  projectId: string;
  startedAt: number;
  finishedAt?: number;
  status?: string;
  summary?: string;
};

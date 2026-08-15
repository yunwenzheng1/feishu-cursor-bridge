import type { SessionRecord } from "./types.js";

export type Effect =
  | { type: "send_text"; text: string }
  | { type: "send_project_card" }
  | {
      type: "send_confirm_card";
      projectId: string;
      prompt: string;
      mode: "new" | "resume";
      matchedKeywords?: string[];
      matchedCategories?: { id: string; label: string }[];
    }
  | { type: "start_run"; prompt: string; mode: "new" | "resume" }
  | { type: "reject"; text: string }
  | { type: "noop" };

export type ReduceInput = {
  session: SessionRecord;
  event:
    | {
        type: "user_message";
        text: string;
        openId: string;
        isNewTask: boolean;
        hasBoundProject: boolean;
        needsConfirm: boolean;
        matchedKeywords?: string[];
        matchedCategories?: { id: string; label: string }[];
      }
    | { type: "project_selected"; projectId: string; openId: string }
    | { type: "confirm"; openId: string }
    | { type: "cancel"; openId: string }
    | { type: "run_finished" };
  now: number;
};

const ASK_TASK_TEXT = "请描述要做的事";
const REJECT_RUNNING = "进行中，请稍候";
const REJECT_CONFIRM = "无确认权限";
const REJECT_CANCEL = "无取消权限";
const CANCELLED_TEXT = "已取消，任务不会执行";
export const WORKSPACE_PROJECT_ID = "workspace";

export function reduceSession(
  input: ReduceInput,
): { session: SessionRecord; effects: Effect[] } {
  const { session, event, now } = input;
  const base: SessionRecord = { ...session, updatedAt: now };

  if (event.type === "user_message") {
    if (session.status === "running") {
      return { session: base, effects: [{ type: "reject", text: REJECT_RUNNING }] };
    }

    const text = event.text.trim();
    const next: SessionRecord = { ...base, requesterOpenId: event.openId };

    if (event.isNewTask) {
      next.agentId = null;
    }

    if (!text) {
      next.status = "await_task";
      return { session: next, effects: [{ type: "send_text", text: ASK_TASK_TEXT }] };
    }

    // Keep prior task text when continuing an existing agent; follow-ups append.
    // start_run / confirm still use the current `text` (Cursor resume sees history).
    if (event.isNewTask || !session.draftPrompt) {
      next.draftPrompt = text;
    } else if (next.agentId) {
      next.draftPrompt = `${session.draftPrompt}\n---\n${text}`;
    } else {
      next.draftPrompt = text;
    }
    const mode: "new" | "resume" = next.agentId ? "resume" : "new";

    if (event.needsConfirm) {
      next.status = "await_confirm";
      next.projectId = next.projectId ?? WORKSPACE_PROJECT_ID;
      return {
        session: next,
        effects: [
          {
            type: "send_confirm_card",
            projectId: next.projectId ?? WORKSPACE_PROJECT_ID,
            prompt: text,
            mode,
            matchedKeywords: event.matchedKeywords,
            matchedCategories: event.matchedCategories,
          },
        ],
      };
    }

    next.status = "running";
    next.projectId = next.projectId ?? WORKSPACE_PROJECT_ID;
    return { session: next, effects: [{ type: "start_run", prompt: text, mode }] };
  }

  if (event.type === "project_selected") {
    const next: SessionRecord = {
      ...base,
      projectId: event.projectId,
      requesterOpenId: event.openId,
    };
    const prompt = (session.draftPrompt ?? "").trim();
    if (prompt) {
      next.status = "await_confirm";
      next.draftPrompt = prompt;
      const mode: "new" | "resume" = next.agentId ? "resume" : "new";
      return {
        session: next,
        effects: [
          { type: "send_confirm_card", projectId: event.projectId, prompt, mode },
        ],
      };
    }
    next.status = "await_task";
    return { session: next, effects: [{ type: "send_text", text: ASK_TASK_TEXT }] };
  }

  if (event.type === "confirm") {
    if (session.status !== "await_confirm" || session.requesterOpenId !== event.openId) {
      return { session: base, effects: [{ type: "reject", text: REJECT_CONFIRM }] };
    }
    return { session: { ...base, status: "running" }, effects: [{ type: "noop" }] };
  }

  if (event.type === "cancel") {
    if (session.requesterOpenId !== event.openId) {
      return { session: base, effects: [{ type: "reject", text: REJECT_CANCEL }] };
    }
    if (session.status === "running") {
      return { session: base, effects: [{ type: "reject", text: REJECT_RUNNING }] };
    }
    return {
      session: { ...base, status: "idle" },
      effects: [{ type: "send_text", text: CANCELLED_TEXT }],
    };
  }

  return { session: { ...base, status: "idle" }, effects: [{ type: "noop" }] };
}

import { describe, it, expect } from "vitest";
import { buildProjectPickerCard, buildConfirmCard, buildResultCard } from "../../src/feishu/cards.js";

const projects = [
  { id: "crm", name: "CRM", cwd: "D:/repos/crm" },
  { id: "trade", name: "Trade", cwd: "D:/repos/trade", description: "交易" },
];

describe("buildProjectPickerCard", () => {
  it("includes project names and select_project button values", () => {
    const card = buildProjectPickerCard(projects, "oc_1:om_root");
    const json = JSON.stringify(card);

    expect(json).toContain("CRM");
    expect(json).toContain("Trade");
    expect(card).toMatchObject({
      config: { wide_screen_mode: true },
      header: { title: { tag: "plain_text", content: expect.any(String) } },
    });

    const buttons = collectButtons(card);
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatchObject({
      text: { content: "CRM" },
      value: { action: "select_project", projectId: "crm", threadKey: "oc_1:om_root" },
    });
    expect(buttons[1]).toMatchObject({
      text: { content: "Trade" },
      value: { action: "select_project", projectId: "trade", threadKey: "oc_1:om_root" },
    });
  });
});

describe("buildConfirmCard", () => {
  it("shows project details and confirm/cancel buttons", () => {
    const card = buildConfirmCard({
      token: "tok_abc",
      projectName: "CRM",
      cwd: "D:/repos/crm",
      prompt: "fix login bug",
      mode: "new",
      threadKey: "oc_1:om_root",
    });
    const json = JSON.stringify(card);

    expect(json).toContain("CRM");
    expect(json).toContain("D:/repos/crm");
    expect(json).toContain("fix login bug");
    expect(json).toContain("新任务");

    const buttons = collectButtons(card);
    const byAction = Object.fromEntries(buttons.map((b) => [b.value.action, b]));

    expect(byAction.confirm.value).toEqual({
      action: "confirm",
      token: "tok_abc",
      threadKey: "oc_1:om_root",
    });
    expect(byAction.cancel.value).toEqual({
      action: "cancel",
      token: "tok_abc",
      threadKey: "oc_1:om_root",
    });
    expect(byAction.switch_project).toBeUndefined();
  });

  it("shows risk categories and keywords when provided", () => {
    const card = buildConfirmCard({
      token: "tok_r",
      projectName: "本地工作区",
      cwd: "D:/ws",
      prompt: "改表加一列",
      mode: "resume",
      threadKey: "oc_1",
      riskCategories: ["表结构变更"],
      matchedKeywords: ["加一列"],
    });
    const json = JSON.stringify(card);
    expect(json).toContain("风险类型");
    expect(json).toContain("表结构变更");
    expect(json).toContain("风险词");
    expect(json).toContain("加一列");
    expect(json).toContain("续聊");
  });
});

function collectButtons(card: object): Array<{ text: { content: string }; value: Record<string, string> }> {
  const elements = (card as { elements?: unknown[] }).elements ?? [];
  const buttons: Array<{ text: { content: string }; value: Record<string, string> }> = [];
  for (const el of elements) {
    const action = el as { tag?: string; actions?: unknown[] };
    if (action.tag === "action" && Array.isArray(action.actions)) {
      for (const btn of action.actions) {
        buttons.push(btn as { text: { content: string }; value: Record<string, string> });
      }
    }
  }
  return buttons;
}

describe("buildResultCard", () => {
  it("uses green header for finished and includes summary", () => {
    const card = buildResultCard({
      status: "finished",
      summary: "申请单 83288 已提交",
      runId: "run-abc",
    });
    const json = JSON.stringify(card);
    expect(json).toContain("任务完成");
    expect(json).toContain("green");
    expect(json).toContain("83288");
    expect(json).toContain("run-abc");
  });

  it("uses red header for errors", () => {
    const card = buildResultCard({ status: "error", summary: "认证失败" });
    expect(JSON.stringify(card)).toContain("任务失败");
    expect(JSON.stringify(card)).toContain("red");
  });
});

import type { CardButtonValue, ConfirmCardOpts, ProjectOption } from "./types.js";

type CardElement = Record<string, unknown>;

function button(label: string, type: "primary" | "default" | "danger", value: CardButtonValue): CardElement {
  return {
    tag: "button",
    text: { tag: "plain_text", content: label },
    type,
    value,
  };
}

function actionRow(actions: CardElement[]): CardElement {
  return { tag: "action", actions };
}

function markdown(content: string): CardElement {
  return { tag: "div", text: { tag: "lark_md", content } };
}

export function buildProjectPickerCard(projects: ProjectOption[], threadKey: string): object {
  const projectButtons = projects.map((p) =>
    button(p.name, "primary", {
      action: "select_project",
      projectId: p.id,
      threadKey,
    })
  );

  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: "选择项目" },
    },
    elements: [
      markdown("请选择要使用的代码仓库："),
      actionRow(projectButtons),
    ],
  };
}

export function buildConfirmCard(opts: ConfirmCardOpts): object {
  const modeLabel = opts.mode === "new" ? "新任务" : "续聊";
  const lines = [
    `**项目：** ${opts.projectName}`,
    `**目录：** \`${opts.cwd}\``,
    `**模式：** ${modeLabel}`,
    `**任务：** ${opts.prompt}`,
  ];
  if (opts.riskCategories?.length) {
    lines.push(`**风险类型：** ${opts.riskCategories.join("、")}`);
  }
  if (opts.matchedKeywords?.length) {
    lines.push(`**风险词：** ${opts.matchedKeywords.join("、")}`);
  }

  const base = { token: opts.token, threadKey: opts.threadKey };

  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: "确认执行任务" },
    },
    elements: [
      markdown(lines.join("\n")),
      actionRow([
        button("确认执行", "primary", { action: "confirm", ...base }),
        button("取消", "default", { action: "cancel", ...base }),
      ]),
    ],
  };
}

export type ResultCardOpts = {
  status: string;
  summary: string;
  runId?: string;
};

/** Interactive result card so completion is visible (plain text is easy to miss). */
export function buildResultCard(opts: ResultCardOpts): object {
  const ok = opts.status === "finished";
  const retrying = opts.status === "retrying";
  const title = retrying
    ? "任务重试中"
    : ok
      ? "任务完成"
      : opts.status === "cancelled"
        ? "任务已取消"
        : "任务失败";
  const template = retrying ? "orange" : ok ? "green" : "red";
  const body = (opts.summary || opts.status).slice(0, 3500);
  const elements: CardElement[] = [markdown(body)];
  if (opts.runId) {
    elements.push(markdown(`run \`${opts.runId}\``));
  }
  return {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: "plain_text", content: title },
      template,
    },
    elements,
  };
}

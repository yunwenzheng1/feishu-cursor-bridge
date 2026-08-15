import { describe, it, expect } from "vitest";
import {
  matchDangerKeywords,
  matchDangerRules,
  needsDangerConfirm,
} from "../../src/session/danger.js";

describe("matchDangerKeywords", () => {
  const keys = ["发布", "drop", "push"];

  it("matches case-insensitive substring", () => {
    expect(matchDangerKeywords("请 DROP 表", keys)).toEqual(["drop"]);
    expect(matchDangerKeywords("准备发布测试环境", keys)).toEqual(["发布"]);
  });

  it("returns empty when safe", () => {
    expect(matchDangerKeywords("查一下 SIT 日志", keys)).toEqual([]);
  });
});

const defaultRules = [
  {
    id: "shell",
    label: "本机命令",
    keywords: ["执行命令", "跑命令", "powershell"],
    patterns: ["\\bpowershell\\b", "\\bcmd\\b", "\\bbash\\b"],
  },
  {
    id: "db_dml",
    label: "库表数据变更",
    keywords: ["改成", "修改为", "更新记录", "删除数据"],
    patterns: ["\\binsert\\b", "\\bupdate\\b", "\\bdelete\\b"],
  },
  {
    id: "db_ddl",
    label: "表结构变更",
    keywords: ["加一列", "加字段", "建表", "删表", "drop"],
    patterns: ["\\balter\\b", "\\bdrop\\b", "\\btruncate\\b", "create\\s+table"],
  },
];

describe("matchDangerRules", () => {
  it("hits shell category for powershell request", () => {
    const m = matchDangerRules("帮我执行一条 powershell 查进程", {
      dangerKeywords: ["发布"],
      rules: defaultRules,
    });
    expect(needsDangerConfirm(m)).toBe(true);
    expect(m.categories.map((c) => c.id)).toContain("shell");
  });

  it("hits shell for restart computer / shutdown", () => {
    const rules = [
      {
        id: "shell",
        label: "本机命令",
        keywords: ["重启电脑", "重启本机", "关机"],
        patterns: ["\\breboot\\b", "\\bshutdown\\b"],
      },
    ];
    for (const text of ["帮我重启电脑", "shutdown /r /t 0", "reboot now"]) {
      const m = matchDangerRules(text, { dangerKeywords: [], rules });
      expect(needsDangerConfirm(m), text).toBe(true);
      expect(m.categories.map((c) => c.id)).toContain("shell");
    }
  });

  it("hits db_dml for Chinese rewrite request", () => {
    const m = matchDangerRules("把表 X 的 sku_code 全部改成 Y", {
      dangerKeywords: [],
      rules: defaultRules,
    });
    expect(m.categories.map((c) => c.id)).toContain("db_dml");
  });

  it("hits db_dml for UPDATE SQL", () => {
    const m = matchDangerRules("UPDATE t SET a=1 WHERE id=2", {
      dangerKeywords: [],
      rules: defaultRules,
    });
    expect(m.categories.map((c) => c.id)).toContain("db_dml");
  });

  it("hits db_ddl for alter / drop index", () => {
    const m = matchDangerRules("给表加一列 / drop 索引", {
      dangerKeywords: [],
      rules: defaultRules,
    });
    expect(m.categories.map((c) => c.id)).toEqual(
      expect.arrayContaining(["db_ddl"]),
    );
  });

  it("does not confirm safe read-only asks", () => {
    for (const text of ["查一下 SIT 日志", "select count(*) from t"]) {
      const m = matchDangerRules(text, {
        dangerKeywords: ["发布"],
        rules: defaultRules,
      });
      expect(needsDangerConfirm(m)).toBe(false);
    }
  });

  it("still matches flat dangerKeywords without rules", () => {
    const m = matchDangerRules("准备发布测试环境", {
      dangerKeywords: ["发布"],
      rules: [],
    });
    expect(m.keywords).toEqual(["发布"]);
    expect(m.categories).toEqual([]);
    expect(needsDangerConfirm(m)).toBe(true);
  });
});

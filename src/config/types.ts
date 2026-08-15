import { z } from "zod";

const whitelistEntry = z
  .object({
    openId: z.string().optional(),
    employeeId: z.string().optional(),
    name: z.string().optional(),
  })
  .refine((e) => Boolean(e.openId || e.employeeId), {
    message: "whitelist entry needs openId or employeeId",
  });

export const AppConfigSchema = z.object({
  transport: z.enum(["websocket", "webhook"]),
  feishu: z.object({
    appId: z.string().min(1),
    appSecret: z.string().min(1),
    verificationToken: z.string().optional(),
    encryptKey: z.string().optional(),
    httpPort: z.number().int().positive().default(8765),
  }),
  cursor: z.object({
    apiKey: z.string().min(1),
    model: z.string().min(1).default("composer-2.5"),
    /**
     * Local Agent settingSources. Include "user" so ~/.cursor/mcp.json
     * (cmdb-deploy, mysql, sls, …) is available to Feishu-triggered runs.
     */
    settingSources: z
      .array(z.enum(["project", "user", "team", "mdm", "plugins", "all"]))
      .default(["project", "user"]),
  }),
  whitelist: z.array(whitelistEntry).min(1),
  workspace: z.object({
    cwd: z.string().min(1),
  }),
  confirm: z
    .object({
      /** Flat keywords (legacy + deploy-style risks). Merged with `rules` at match time. */
      dangerKeywords: z.array(z.string()).default([]),
      /** Categorized rules: shell / db_dml / db_ddl (and any custom). */
      rules: z
        .array(
          z.object({
            id: z.string().min(1),
            label: z.string().min(1),
            keywords: z.array(z.string()).default([]),
            /** JS RegExp source strings; matched with `i` flag. */
            patterns: z.array(z.string()).default([]),
          }),
        )
        .default([]),
    })
    .default({ dangerKeywords: [], rules: [] }),
  agent: z
    .object({
      systemPrompt: z.string().default(""),
    })
    .default({ systemPrompt: "" }),
  /**
   * Report Feishu-triggered Cursor run token usage to Agent Board
   * (POST {url}/api/usage/report). Credentials via env recommended.
   */
  agentBoard: z
    .object({
      enabled: z.boolean().default(false),
      url: z.string().default(""),
      apiKey: z.string().default(""),
      clientId: z.string().default(""),
    })
    .default({ enabled: false, url: "", apiKey: "", clientId: "" }),
  projects: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        cwd: z.string().min(1),
        description: z.string().optional(),
      })
    )
    .default([]),
  session: z.object({
    newTaskKeywords: z.array(z.string()).default(["新任务", "/new"]),
    confirmTimeoutMinutes: z.number().positive().default(30),
    maxParallelRuns: z.number().int().positive().default(3),
    /** Hard cap for one Cursor run (minutes). */
    runTimeoutMinutes: z.number().positive().default(15),
    /** Cancel if stream has no events for this many minutes. */
    streamIdleTimeoutMinutes: z.number().positive().default(5),
  }),
  progress: z.object({
    milestones: z.array(z.enum(["started", "progress", "files_changed", "finished"])),
  }),
  sqlitePath: z.string().default("./data/bridge.sqlite"),
}).refine(
  (cfg) => cfg.transport !== "webhook" || Boolean(cfg.feishu.verificationToken),
  {
    message: "feishu.verificationToken is required when transport is webhook",
    path: ["feishu", "verificationToken"],
  },
);

export type AppConfig = z.infer<typeof AppConfigSchema>;

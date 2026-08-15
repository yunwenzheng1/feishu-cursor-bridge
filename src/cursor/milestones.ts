export type Milestone =
  | { type: "started"; agentId: string; runId: string }
  | { type: "progress"; text: string }
  | { type: "files_changed"; files: string[] }
  | { type: "finished"; status: string; summary: string };

const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".py", ".rb", ".go",
  ".rs", ".java", ".kt", ".kts", ".swift", ".cs", ".cpp", ".cc", ".cxx", ".c",
  ".h", ".hpp", ".hh", ".vue", ".svelte", ".css", ".scss", ".sass", ".less",
  ".html", ".htm", ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
  ".env", ".sh", ".bash", ".zsh", ".ps1", ".bat", ".sql", ".md", ".mdx",
  ".txt", ".php", ".pl", ".lua", ".r", ".scala", ".clj", ".cljs", ".ex",
  ".exs", ".erl", ".hs", ".ml", ".mli", ".nim", ".dart", ".gradle", ".tf",
  ".dockerfile", ".makefile",
]);

function looksLikePath(s: string): boolean {
  if (typeof s !== "string" || s.length === 0) return false;
  if (s.includes("/") || s.includes("\\")) return true;
  const lower = s.toLowerCase();
  for (const ext of SOURCE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function extractFilesFromEvents(events: unknown[]): string[] {
  const files = new Set<string>();
  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    const rec = ev as Record<string, unknown>;
    for (const key of ["path", "filePath", "uri"] as const) {
      const v = rec[key];
      if (typeof v === "string" && looksLikePath(v)) {
        files.add(v);
      }
    }
  }
  return [...files];
}

export function summarizeAssistantText(events: unknown[]): string {
  const parts: string[] = [];
  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    if ((ev as { type?: string }).type !== "assistant") continue;
    const content = (ev as { message?: { content?: unknown[] } }).message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      if ((block as { type?: string }).type !== "text") continue;
      const t = (block as { text?: string }).text;
      if (typeof t === "string") parts.push(t);
    }
  }
  const joined = parts.join("");
  return joined.length > 2000 ? joined.slice(0, 2000) : joined;
}

export function isNewTask(text: string, keywords: string[]): boolean {
  const t = text.trim();
  return keywords.some((k) => {
    if (t === k) return true;
    if (!t.startsWith(k)) return false;
    // Allow "新任务 查日志" and "新任务，sit环境..." (CJK / ASCII punctuation).
    const next = t[k.length];
    return typeof next === "string" && /[\s,，。.!！？、；;：:…]/.test(next);
  });
}

export function stripBotMention(text: string): string {
  return text
    .replace(/@_user_\d+/g, "")
    .replace(/^@[^\s]+\s+/g, "")
    .trim();
}

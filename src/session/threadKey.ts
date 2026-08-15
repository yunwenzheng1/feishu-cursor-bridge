export function buildThreadKey(chatId: string, rootId?: string | null): string {
  if (!rootId) return chatId;
  return `${chatId}:${rootId}`;
}

export function buildAgentPrompt(systemPrompt: string, userText: string): string {
  const sys = systemPrompt.trim();
  const user = userText.trim();
  if (!sys) return user;
  return `${sys}\n\n用户请求：\n${user}`;
}

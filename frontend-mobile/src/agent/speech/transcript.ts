/** 把语音结果合并进用户已经输入的文字，避免覆盖原内容 */
export function composeSpeechText(base: string, finalText: string, interimText: string): string {
  const prefix = String(base ?? "").replace(/\s+$/, "");
  const speech = `${finalText ?? ""}${interimText ?? ""}`.trim();
  if (!speech) return base;
  return prefix ? `${prefix} ${speech}` : speech;
}

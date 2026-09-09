/** 生成 CSV 字符串（带 BOM，Excel 可正确识别中文） */
export function toCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const escape = (v: string | number | null | undefined) => {
    const s = String(v ?? "");
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [headers, ...rows].map((r) => r.map(escape).join(","));
  return "\uFEFF" + lines.join("\r\n");
}

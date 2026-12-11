// 群记录搜索：从事件里取出能搜的文字（Hub 和界面共用，界面拿它做摘要）
import type { GroupEvent } from "./types.js";

const FIELDS = ["text", "title", "note", "path", "action", "detail", "safeSummary", "summary", "question", "conclusion", "name"] as const;

/** 一条事件里能被搜到的文字 */
export function eventSearchText(ev: GroupEvent): string {
  const p = (ev.payload ?? {}) as unknown as Record<string, unknown>;
  // 撤回的消息搜不到原文
  if (ev.kind === "message" && p.recalledAt) return "";
  const parts: string[] = [];
  for (const k of FIELDS) {
    const v = p[k];
    if (typeof v === "string" && v) parts.push(v);
  }
  if (ev.kind === "tool_call" && p.input !== undefined) {
    try {
      parts.push(JSON.stringify(p.input).slice(0, 2000));
    } catch {
      /* 忽略 */
    }
  }
  if (Array.isArray(p.files)) parts.push(p.files.map((f) => (typeof f === "string" ? f : ((f as { path?: string }).path ?? ""))).join(" "));
  return parts.join("\n");
}

/** 搜索词拆成几个词，都要出现（不分大小写） */
export function searchTerms(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
}

/** 「#275」或「275」：按序号找 */
export function searchIdOf(query: string): number | null {
  const m = query.trim().match(/^#?(\d{1,9})$/);
  return m ? Number(m[1]) : null;
}

export function matchesTerms(ev: GroupEvent, terms: string[]): boolean {
  if (!terms.length) return false;
  const t = eventSearchText(ev).toLowerCase();
  return terms.every((w) => t.includes(w));
}

/** 命中处前后各截一段做摘要 */
export function searchSnippet(ev: GroupEvent, terms: string[], width = 90): string {
  const text = eventSearchText(ev).replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  const at = terms.length ? Math.max(0, lower.indexOf(terms[0]!)) : 0;
  const start = Math.max(0, at - Math.floor(width / 3));
  const end = Math.min(text.length, start + width);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

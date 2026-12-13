// 审批卡的一句话摘要：给群里其他成员的模型看、写进自动通过的记录。
// 只从结构化字段里挑命令、路径、网址，先去掉凭据再压成一行，取不到就只用动作名。
import { tr } from "../shared/i18n.js";

const BEARER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const SECRET_KV =
  /\b([A-Za-z0-9_]*(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|_key)[A-Za-z0-9_]*|authorization|auth|cookie)\b(["']?\s*[:=]\s*|\s+)(["']?)[^\s"'&,;]+/gi;
const SECRET_WORDS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g, // OpenAI / Anthropic 风格
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g, // GitHub
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, // JWT
  /\b[A-Za-z0-9+/_-]{40,}={0,2}/g, // 很长的随机串
];
const URL_CREDS = /(\w+:\/\/)[^\s/@:]+:[^\s/@]+@/g;

export function redactSecrets(text: string): string {
  let s = text
    .replace(URL_CREDS, "$1***@")
    .replace(BEARER, "$1 ***")
    .replace(SECRET_KV, (_m, k: string, sep: string, q: string) => `${k}${sep}${q}***`);
  for (const re of SECRET_WORDS) s = s.replace(re, "***");
  return s;
}

const FIELDS = ["command", "cmd", "file_path", "path", "notebook_path", "url", "query", "pattern"];

function pick(detail: string): string | null {
  // Claude / API 的 detail 最后一行是工具参数的 JSON
  for (const line of detail.split("\n").reverse()) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      for (const f of FIELDS) {
        const v = o[f];
        if (typeof v === "string" && v.trim()) return v;
        if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v.join(" ");
      }
    } catch {
      // 不是 JSON
    }
  }
  const first = detail.split("\n").find((l) => l.trim() && !l.trim().startsWith("{"));
  return first ?? null;
}

/** 「动作：命令或路径」，单行、去凭据、最多 max 字 */
export function approvalSummary(action: string, detail: string, max = 80): string {
  const what = pick(detail);
  const raw = what ? tr(`${action}：${what}`, `${action}: ${what}`) : action;
  const one = redactSecrets(raw).replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

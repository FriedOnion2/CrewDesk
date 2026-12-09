// API 错误的分类与脱敏：错误信息会进事件、日志和界面，不能带出 Key。

/** 把 Key 本身和任何像 Key 的串替换掉 */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) {
    const k = s.trim();
    if (k.length >= 6) out = out.split(k).join("***");
  }
  return out
    .replace(/\b(sk|ak|pk|rk)-[A-Za-z0-9_\-*.]{6,}/g, "$1-***")
    .replace(/(bearer\s+)[A-Za-z0-9_\-.=]{12,}/gi, "$1***")
    .replace(/(x-api-key["'\s:=]+)[A-Za-z0-9_\-.]{12,}/gi, "$1***");
}

interface ErrLike {
  status?: number;
  message?: string;
  name?: string;
  code?: string;
  headers?: Headers | Record<string, string> | null;
  error?: unknown;
  cause?: unknown;
}

export function statusOf(e: unknown): number | undefined {
  const s = (e as ErrLike | undefined)?.status;
  return typeof s === "number" ? s : undefined;
}

export function isAbort(e: unknown): boolean {
  const x = e as ErrLike | undefined;
  return x?.name === "AbortError" || x?.name === "APIUserAbortError" || /aborted|abort/i.test(x?.message ?? "") && !statusOf(e);
}

/** 网络错误、超时、429、5xx（含 Anthropic 的 529 过载）可以重试 */
export function isRetryable(e: unknown): boolean {
  if (isAbort(e)) return false;
  const s = statusOf(e);
  if (s === undefined) return true; // 连接失败、超时、流中断
  return s === 408 || s === 409 || s === 429 || s >= 500;
}

export function retryAfterMs(e: unknown): number | undefined {
  const h = (e as ErrLike | undefined)?.headers;
  if (!h) return undefined;
  const get = (k: string) => (typeof (h as Headers).get === "function" ? (h as Headers).get(k) : (h as Record<string, string>)[k]);
  const ms = Number(get("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const raw = get("retry-after");
  if (!raw) return undefined;
  const sec = Number(raw);
  if (Number.isFinite(sec)) return sec * 1000;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

export function isContextOverflow(e: unknown): boolean {
  const s = statusOf(e);
  if (s !== 400 && s !== 413 && s !== 422) return false;
  return /context|too long|maximum.*tokens|token limit|prompt is too long|上下文|超长|超出.*长度/i.test(describeApiError(e));
}

export function isToolRejection(e: unknown): boolean {
  const s = statusOf(e);
  if (s !== 400 && s !== 422) return false;
  return /\btools?\b|function|tool_choice|不支持工具/i.test(describeApiError(e));
}

/** 给人看的一句话（已脱敏） */
export function describeApiError(e: unknown, secrets: string[] = []): string {
  const x = (e ?? {}) as ErrLike;
  const s = statusOf(e);
  let body = "";
  const inner = x.error as { error?: { message?: string }; message?: string } | undefined;
  if (inner && typeof inner === "object") body = inner.error?.message ?? inner.message ?? "";
  let msg = body || x.message || String(e);
  if (!s && x.cause instanceof Error && x.cause.message && !msg.includes(x.cause.message)) msg = `${msg}（${x.cause.message}）`;
  const prefix =
    s === 401 || s === 403
      ? "Key 无效或没有权限"
      : s === 404
        ? "地址或模型不存在"
        : s === 429
          ? "被限流（429）"
          : s && s >= 500
            ? `厂商服务出错（${s}）`
            : s
              ? `HTTP ${s}`
              : "网络错误";
  return redactSecrets(`${prefix}：${msg}`.slice(0, 600), secrets);
}

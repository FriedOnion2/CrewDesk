// 识别导入的接入：先查免费的模型列表，按响应形状判断是 OpenAI 兼容还是 Anthropic 兼容；
// 「测试连接」才会发一条极短的真实请求（会消耗少量额度），并顺便看支不支持工具调用。
import { cleanBaseUrl, type ApiDetectResult, type ApiDetectedFormat, type ApiKind, type ApiModel, type ApiTestResult, type ToolSupport } from "../../shared/api-providers.js";
import { AnthropicWire } from "./anthropic-wire.js";
import { describeApiError, redactSecrets } from "./errors.js";
import type { WireClient } from "./neutral.js";
import { OpenAIWire } from "./openai-wire.js";

const PROBE_TIMEOUT_MS = 12_000;
const ANTHROPIC_VERSION = "2023-06-01";

/** 给 SDK 用的两个候选前缀：用户填的原样，和补上（或去掉）/v1 的 */
export function baseCandidates(raw: string): { root: string; v1: string; asGiven: string } {
  const u = cleanBaseUrl(raw);
  const endsV1 = /\/v1$/i.test(u);
  return { asGiven: u, root: endsV1 ? u.slice(0, -3) : u, v1: endsV1 ? u : `${u}/v1` };
}

function openAIModels(body: unknown): ApiModel[] | null {
  const b = body as { object?: unknown; data?: unknown };
  if (!b || !Array.isArray(b.data)) return null;
  const items = b.data as Record<string, unknown>[];
  // Anthropic 形状：有 type:"model" / display_name，没有 object:"model"
  if (items.length && items.every((m) => m.type === "model" && m.object === undefined)) return null;
  if (b.object !== undefined && b.object !== "list") return null;
  return items
    .filter((m) => typeof m.id === "string")
    .map((m) => {
      const ctx = Number(m.context_length ?? m.context_window ?? m.max_context_length ?? (m.top_provider as { context_length?: number } | undefined)?.context_length);
      const name = typeof m.name === "string" && m.name !== m.id ? m.name : undefined;
      return { id: m.id as string, ...(name ? { label: name } : {}), ...(Number.isFinite(ctx) && ctx > 0 ? { contextWindow: ctx } : {}) };
    });
}

function anthropicModels(body: unknown): ApiModel[] | null {
  const b = body as { data?: unknown; has_more?: unknown };
  if (!b || !Array.isArray(b.data)) return null;
  const items = b.data as Record<string, unknown>[];
  const shaped = items.length ? items.every((m) => m.type === "model" && typeof m.id === "string") : b.has_more !== undefined;
  if (!shaped) return null;
  return items.map((m) => {
    const ctx = Number(m.max_input_tokens ?? m.context_window);
    return {
      id: m.id as string,
      ...(typeof m.display_name === "string" && m.display_name !== m.id ? { label: m.display_name } : {}),
      ...(Number.isFinite(ctx) && ctx > 0 ? { contextWindow: ctx } : {}),
    };
  });
}

async function getJson(url: string, headers: Record<string, string>, f: typeof fetch): Promise<{ status: number | null; body?: unknown; note: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await f(url, { headers: { accept: "application/json", ...headers }, signal: ctrl.signal });
    const raw = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return { status: res.status, note: res.ok ? "返回的不是 JSON" : `HTTP ${res.status}` };
    }
    return { status: res.status, body, note: res.ok ? "ok" : `HTTP ${res.status}` };
  } catch (e) {
    return { status: null, note: ctrl.signal.aborted ? "超时" : e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** 只发 GET /models：不花钱 */
export async function detectFormats(baseUrl: string, apiKey: string, f: typeof fetch = fetch): Promise<ApiDetectResult> {
  const c = baseCandidates(baseUrl);
  const attempts: ApiDetectResult["attempts"] = [];
  const formats: ApiDetectedFormat[] = [];

  // OpenAI：{base}/models，其次 {base}/v1/models
  const openaiBases = [...new Set([c.asGiven, c.v1])];
  for (const b of openaiBases) {
    const url = `${b}/models`;
    const r = await getJson(url, { authorization: `Bearer ${apiKey}` }, f);
    const models = r.status !== null && r.status < 300 ? openAIModels(r.body) : null;
    attempts.push({ kind: "openai", url, status: r.status, note: models ? `识别为 OpenAI 格式，${models.length} 个模型` : r.note === "ok" ? "不是 OpenAI 的列表格式" : r.note });
    if (models) {
      formats.push({ kind: "openai", baseUrl: b, models });
      break;
    }
  }

  // Anthropic：SDK 固定加 /v1，所以 baseURL 是去掉 /v1 的根
  {
    const url = `${c.root}/v1/models`;
    const r = await getJson(url, { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION }, f);
    const models = r.status !== null && r.status < 300 ? anthropicModels(r.body) : null;
    attempts.push({ kind: "anthropic", url, status: r.status, note: models ? `识别为 Anthropic 格式，${models.length} 个模型` : r.note === "ok" ? "不是 Anthropic 的列表格式" : r.note });
    if (models) {
      // 分页：最多再翻几页
      let page = r.body as { has_more?: boolean; last_id?: string };
      for (let i = 0; i < 5 && page?.has_more && page.last_id; i++) {
        const more = await getJson(`${url}?after_id=${encodeURIComponent(page.last_id)}&limit=100`, { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION }, f);
        const extra = more.status !== null && more.status < 300 ? anthropicModels(more.body) : null;
        if (!extra) break;
        models.push(...extra);
        page = more.body as typeof page;
      }
      formats.push({ kind: "anthropic", baseUrl: c.root, models });
    }
  }
  for (const a of attempts) a.note = redactSecrets(a.note, [apiKey]);
  return { formats, attempts };
}

/** 没有 models 接口时，按用户手选的格式推出交给 SDK 的 baseURL */
export function sdkBaseUrl(kind: ApiKind, baseUrl: string): string {
  const c = baseCandidates(baseUrl);
  return kind === "anthropic" ? c.root : c.asGiven;
}

export function makeWire(kind: ApiKind, baseUrl: string, apiKey: string, f?: typeof fetch): WireClient {
  const cfg = { baseUrl, apiKey, ...(f ? { fetch: f } : {}) };
  return kind === "anthropic" ? new AnthropicWire(cfg) : new OpenAIWire(cfg);
}

const PING_TOOL = {
  name: "ping",
  description: "Connectivity check. Call this tool exactly once with {\"ok\": true}.",
  parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
};

function looksLikeToolRejection(msg: string): boolean {
  return /tool|function|unsupported|not support|不支持/i.test(msg);
}

/** 测试连接：极短的真实请求（max_tokens 很小），会消耗少量额度。只在用户点了「测试连接」时调用。 */
export async function testConnection(kind: ApiKind, baseUrl: string, apiKey: string, model: string, f?: typeof fetch): Promise<ApiTestResult> {
  const wire = makeWire(kind, baseUrl, apiKey, f);
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  const base = { model, system: "", maxOutputTokens: 48, signal: ctrl.signal };
  try {
    let support: ToolSupport;
    let reply = "";
    try {
      const r = await wire.step({ ...base, messages: [{ role: "user", text: "Call the ping tool now." }], tools: [PING_TOOL] }, { onText: () => undefined });
      support = r.toolCalls.length ? "yes" : "accepted";
      reply = r.text;
    } catch (e) {
      const msg = describeApiError(e, [apiKey]);
      const status = (e as { status?: number }).status;
      // 带 tools 被拒（400/422 且提到 tools）：去掉工具再试一次，通了就是「只聊天」
      if (!(status === 400 || status === 422) || !looksLikeToolRejection(msg)) throw e;
      const r = await wire.step({ ...base, messages: [{ role: "user", text: "Reply with: ok" }], tools: [] }, { onText: () => undefined });
      support = "no";
      reply = r.text;
    }
    const latencyMs = Date.now() - started;
    const label = support === "yes" ? "支持工具调用" : support === "accepted" ? "接受了工具参数（这次没调用，按支持处理）" : "不支持工具调用，只能当「只聊天」成员";
    return { ok: true, toolSupport: support, latencyMs, message: `连接正常，${label}`, reply: reply.slice(0, 80) };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, message: describeApiError(e, [apiKey]) };
  } finally {
    clearTimeout(timer);
  }
}

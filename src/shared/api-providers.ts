import { tr } from "./i18n.js";
// 导入的 API 接入（OpenAI 兼容 / Anthropic 兼容）：界面和 Hub 共用的纯类型与纯函数，不能 import Node 模块。

/** 线格式：OpenAI Chat Completions 或 Anthropic Messages */
export type ApiKind = "openai" | "anthropic";

export const API_KIND_LABEL: Record<ApiKind, string> = {
  openai: tr("OpenAI 兼容", "OpenAI-compatible"),
  anthropic: tr("Anthropic 兼容", "Anthropic-compatible"),
};

/** 工具调用支持：yes = 测试时真的调用了工具；accepted = 接受了 tools 参数但没调用；no = 不支持，只聊天 */
export type ToolSupport = "yes" | "accepted" | "no";

export interface ApiModel {
  id: string;
  label?: string;
  contextWindow?: number;
}

/** 界面上显示的接入信息（不含 Key，只有后 4 位） */
export interface ApiProviderMeta {
  vendor: string;
  kind: ApiKind;
  baseUrl: string;
  /** 形如「…a1b2」 */
  keyHint: string;
  maxSteps: number;
  maxOutputTokens: number;
  /** 测出来的工具调用支持情况，按模型 id */
  toolSupport: Record<string, ToolSupport>;
}

/** 导入或编辑时填的东西 */
export interface ApiProviderInput {
  /** 编辑时带上 */
  id?: string;
  vendor: string;
  baseUrl: string;
  /** 编辑时不填表示沿用原来的 Key */
  apiKey?: string;
  kind: ApiKind;
  models: ApiModel[];
  maxSteps?: number;
  maxOutputTokens?: number;
  toolSupport?: Record<string, ToolSupport>;
}

export interface ApiDetectInput {
  baseUrl: string;
  /** 编辑已有接入时可以不填，用存着的 Key */
  apiKey?: string;
  providerId?: string;
}

export interface ApiDetectedFormat {
  kind: ApiKind;
  /** 交给 SDK 的 baseURL（OpenAI 含 /v1 这类前缀；Anthropic 不含 /v1） */
  baseUrl: string;
  models: ApiModel[];
}

export interface ApiDetectResult {
  formats: ApiDetectedFormat[];
  /** 每次探测的结果，给界面看（不含 Key） */
  attempts: { kind: ApiKind; url: string; status: number | null; note: string }[];
}

export interface ApiTestInput extends ApiDetectInput {
  kind: ApiKind;
  model: string;
}

export interface ApiTestResult {
  ok: boolean;
  toolSupport?: ToolSupport;
  latencyMs: number;
  message: string;
  /** 回复的前几十个字 */
  reply?: string;
}

/** 删除时还在用它的成员 */
export interface ApiProviderUsage {
  deleted: boolean;
  usedBy: { groupName: string; memberName: string }[];
}

export const API_DEFAULTS = { maxSteps: 40, maxOutputTokens: 8192, contextWindow: 64_000 };

export function keyHint(key: string): string {
  const k = key.trim();
  return k.length <= 4 ? "…" : `…${k.slice(-4)}`;
}

/** 去掉空白、结尾的斜杠和常见的接口后缀（用户常把完整的 chat/completions 地址贴进来） */
export function cleanBaseUrl(raw: string): string {
  let u = raw.trim().replace(/^["'<]+|["'>]+$/g, "");
  if (u && !/^https?:\/\//i.test(u)) u = `https://${u}`;
  u = u.replace(/[?#].*$/, "").replace(/\/+$/, "");
  u = u.replace(/\/(chat\/completions|completions|messages|models|responses)$/i, "");
  return u.replace(/\/+$/, "");
}

/** 识别时会试带 /v1 和不带 /v1 的同一根地址。切换站点或租户路径必须重新提供 Key。 */
export function apiRoot(s: string): string {
  return cleanBaseUrl(s).replace(/\/v1$/i, "");
}

export function sameApiRoot(a: string, b: string): boolean {
  return apiRoot(a) === apiRoot(b);
}

/** 粘贴的连接信息里认出来的东西 */
export interface ParsedConnection {
  baseUrl?: string;
  apiKey?: string;
  vendor?: string;
  kind?: ApiKind;
  model?: string;
}

const URL_KEYS = ["url", "baseurl", "base_url", "baseURL", "endpoint", "api_base", "apibase", "host", "openai_base_url", "anthropic_base_url", "server"];
const KEY_KEYS = ["key", "apikey", "api_key", "apiKey", "token", "secret", "openai_api_key", "anthropic_api_key", "anthropic_auth_token", "access_token"];
const NAME_KEYS = ["name", "vendor", "provider", "channel", "title"];
const MODEL_KEYS = ["model", "model_name", "default_model"];

function pickFrom(obj: Record<string, unknown>, keys: string[]): string | undefined {
  const lower = new Map(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of keys) {
    const v = lower.get(k.toLowerCase());
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

function walkJson(v: unknown, out: ParsedConnection, depth = 0): void {
  if (depth > 4 || v === null || typeof v !== "object") return;
  if (Array.isArray(v)) {
    for (const x of v) walkJson(x, out, depth + 1);
    return;
  }
  const o = v as Record<string, unknown>;
  out.baseUrl ??= pickFrom(o, URL_KEYS);
  out.apiKey ??= pickFrom(o, KEY_KEYS);
  out.model ??= pickFrom(o, MODEL_KEYS);
  const name = pickFrom(o, NAME_KEYS);
  if (name && !/^https?:/i.test(name)) out.vendor ??= name;
  const type = pickFrom(o, ["_type", "type", "format", "api_type", "protocol"]);
  if (type && /anthropic|claude/i.test(type)) out.kind ??= "anthropic";
  else if (type && /openai|chat/i.test(type)) out.kind ??= "openai";
  for (const x of Object.values(o)) walkJson(x, out, depth + 1);
}

/**
 * 认出粘贴进来的连接信息：JSON（new-api / one-api 渠道分享、各家客户端的配置）、
 * .env 风格的 KEY=VALUE、`export X=...`、或者一段随便写的文字里的网址和 sk- 开头的 Key。
 * 什么都认不出时返回 null。
 */
export function parseConnectionBlob(text: string): ParsedConnection | null {
  const raw = text.trim();
  if (!raw) return null;
  const out: ParsedConnection = {};

  // 1) JSON（允许前后有杂字）
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      walkJson(JSON.parse(raw.slice(start, end + 1)), out);
    } catch {
      // 不是合法 JSON，继续按文本认
    }
  }

  // 2) KEY=VALUE / KEY: VALUE 行
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+|set\s+|\$env:)?([A-Za-z_][\w.-]*)\s*[:=]\s*["']?([^"'\s,]+)["']?\s*,?\s*$/.exec(line);
    if (!m) continue;
    const k = m[1]!.toLowerCase();
    const v = m[2]!;
    if (/base_?url|endpoint|api_?base|host$/.test(k)) out.baseUrl ??= v;
    else if (/key|token|secret/.test(k)) out.apiKey ??= v;
    else if (/model/.test(k)) out.model ??= v;
    if (/anthropic/.test(k)) out.kind ??= "anthropic";
    else if (/openai/.test(k)) out.kind ??= "openai";
  }

  // 3) 随便写的文字：第一个网址、第一个像 Key 的串
  out.baseUrl ??= /https?:\/\/[^\s"'<>，。、；;]+/i.exec(raw)?.[0];
  out.apiKey ??= /\b(sk-[A-Za-z0-9_\-*.]{6,}|[A-Za-z0-9]{8,}\.[A-Za-z0-9_-]{8,})\b/.exec(raw)?.[0];

  if (out.baseUrl) out.baseUrl = cleanBaseUrl(out.baseUrl);
  if (out.baseUrl && !out.vendor) out.vendor = guessVendor(out.baseUrl);
  if (!out.baseUrl && !out.apiKey) return null;
  return out;
}

const KNOWN_VENDORS: [RegExp, string][] = [
  [/deepseek/i, "DeepSeek"],
  [/moonshot|kimi/i, "Kimi"],
  [/dashscope|aliyun|bailian/i, tr("通义", "Qwen")],
  [/bigmodel|zhipu/i, "GLM"],
  [/openrouter/i, "OpenRouter"],
  [/siliconflow/i, tr("硅基流动", "SiliconFlow")],
  [/volces|ark\./i, tr("火山方舟", "Volcano Ark")],
  [/minimax/i, "MiniMax"],
  [/anthropic\.com/i, "Anthropic"],
  [/openai\.com/i, "OpenAI"],
  [/groq/i, "Groq"],
  [/together/i, "Together"],
  [/mistral/i, "Mistral"],
  [/localhost|127\.0\.0\.1/i, tr("本机网关", "Local gateway")],
];

/** 从网址猜厂商名；猜不出就用域名的主体部分 */
export function guessVendor(baseUrl: string): string {
  for (const [re, name] of KNOWN_VENDORS) if (re.test(baseUrl)) return name;
  try {
    const host = new URL(baseUrl).hostname.replace(/^(api|www|open|gateway)\./i, "");
    const main = host.split(".")[0] ?? host;
    return main ? main.charAt(0).toUpperCase() + main.slice(1) : "API";
  } catch {
    return "API";
  }
}

/** 导入的接入的 provider id 前缀：不会和 claude / codex / agy 混淆 */
export const API_PROVIDER_PREFIX = "api-";

export function isApiProviderId(id: string): boolean {
  return id.startsWith(API_PROVIDER_PREFIX);
}

/** Hub 存下来的接入配置（Key 不在这里，单独加密存放） */
export interface ApiProviderConfig {
  id: string;
  vendor: string;
  kind: ApiKind;
  /** 交给 SDK 的 baseURL */
  baseUrl: string;
  models: ApiModel[];
  maxSteps: number;
  /** 0 表示不传（OpenAI 格式默认不传；Anthropic 格式必须传，0 时用默认值） */
  maxOutputTokens: number;
  toolSupport: Record<string, ToolSupport>;
  createdAt: number;
}

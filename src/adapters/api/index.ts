// 导入的 API 接入（OpenAI 兼容 / Anthropic 兼容）作为一个独立的 ProviderAdapter，和 claude/codex/agy 同级。
import type { MemberSpec, ModelInfo, ProviderAdapter, SessionOptions } from "../../core/types.js";
import { API_KIND_LABEL, type ApiProviderConfig } from "../../shared/api-providers.js";
import { makeWire } from "./detect.js";
import { ApiSession } from "./session.js";
import type { ApiToolHost } from "./tools.js";

export interface ApiAdapterDeps {
  /** 每次现取：编辑接入后马上生效 */
  config: () => ApiProviderConfig;
  /** 解密后的 Key，只在内存里 */
  apiKey: () => string;
  host: ApiToolHost;
  sessionsDir?: string;
  onToolsUnsupported?: (model: string) => void;
  /** 单测注入 */
  fetch?: typeof fetch;
  retryBaseMs?: number;
}

export class ApiAdapter implements ProviderAdapter {
  constructor(private readonly deps: ApiAdapterDeps) {}

  get id(): string {
    return this.deps.config().id;
  }

  get label(): string {
    return this.deps.config().vendor;
  }

  /** 导入时选好的模型（不联网；要重新识别在「模型与接入」里点） */
  async listModels(): Promise<ModelInfo[]> {
    const cfg = this.deps.config();
    return cfg.models.map((m) => ({
      id: m.id,
      label: `${m.label ?? m.id}${cfg.toolSupport[m.id] === "no" ? "（只聊天）" : ""}`,
      // API 模型没有统一的推理强度参数：只给一个档，选了也不会传给厂商
      efforts: ["medium"],
      defaultEffort: "medium",
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      inputs: [API_KIND_LABEL[cfg.kind]],
    }));
  }

  createSession(member: MemberSpec, opts: SessionOptions = {}): ApiSession {
    const d = this.deps;
    return new ApiSession(member, opts, {
      config: d.config,
      wire: () => {
        const cfg = d.config();
        return makeWire(cfg.kind, cfg.baseUrl, d.apiKey(), d.fetch);
      },
      secrets: () => [d.apiKey()],
      host: d.host,
      ...(d.sessionsDir ? { sessionsDir: d.sessionsDir } : {}),
      ...(d.onToolsUnsupported ? { onToolsUnsupported: d.onToolsUnsupported } : {}),
      ...(d.retryBaseMs !== undefined ? { retryBaseMs: d.retryBaseMs } : {}),
    });
  }
}

export { detectFormats, sdkBaseUrl, testConnection } from "./detect.js";

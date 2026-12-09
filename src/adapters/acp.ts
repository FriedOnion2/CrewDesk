// 通用 ACP 智能体适配器：会话逻辑和 agy 共用（都是 Agent Client Protocol），只是启动命令、名字和模型列表来自你的配置。
import { mkdir } from "node:fs/promises";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import type { ModelInfo } from "../core/types.js";
import type { AcpAgentConfig, AcpTestResult } from "../shared/acp-agents.js";
import { ACP_DEFAULT_MODEL, AgyAdapter, findOption, selectValues } from "./agy.js";
import { AgyAcpProcess, type AgyProcessOptions } from "./agy/process.js";

export class AcpAdapter extends AgyAdapter {
  override readonly id: string;

  constructor(private readonly config: () => AcpAgentConfig) {
    super({});
    this.id = config().id;
  }

  override get label(): string {
    return this.config().name;
  }

  override get generic(): boolean {
    return true;
  }

  protected override processOptions(): AgyProcessOptions {
    const c = this.config();
    return { command: c.command, args: c.args, label: c.name };
  }

  override async listModels(): Promise<ModelInfo[]> {
    const c = this.config();
    return [
      { id: ACP_DEFAULT_MODEL, label: "它自己的默认模型", efforts: [] },
      ...c.models.filter((m) => m && m !== ACP_DEFAULT_MODEL).map((m) => ({ id: m, label: m, efforts: [] })),
    ];
  }
}

/**
 * 「测试启动」：起进程、握手，在 probeDir 里开一个空会话读模型和模式，然后关掉。
 * 不发任何提示，所以不花模型额度。
 */
export async function probeAcpAgent(c: Pick<AcpAgentConfig, "command" | "args" | "name">, probeDir: string, timeoutMs = 30_000): Promise<AcpTestResult> {
  const t0 = Date.now();
  const proc = new AgyAcpProcess({ command: c.command, args: c.args, label: c.name || c.command });
  const res: AcpTestResult = { ok: false, ms: 0, httpMcp: false, resume: false, systemPrompt: false, models: [], modes: [] };
  const run = async () => {
    const init = await proc.ready();
    res.protocolVersion = init.protocolVersion;
    res.agentName = init.agentInfo?.title ?? init.agentInfo?.name ?? undefined;
    res.agentVersion = init.agentInfo?.version ?? undefined;
    const caps = init.agentCapabilities;
    res.httpMcp = !!caps?.mcpCapabilities?.http;
    res.resume = !!(caps?.sessionCapabilities?.resume || caps?.loadSession);
    const meta = caps?._meta as { antigravity?: { systemPrompt?: { append?: boolean } } } | null | undefined;
    res.systemPrompt = !!(caps?.sessionCapabilities?.systemPrompt || meta?.antigravity?.systemPrompt?.append);
    if (init.authMethods?.length) res.needsAuth = init.authMethods.map((m) => m.name ?? m.id);
    await mkdir(probeDir, { recursive: true });
    try {
      const s = await proc.agent.request("session/new", { cwd: probeDir, mcpServers: [] });
      res.needsAuth = undefined;
      const opts = (s.configOptions ?? []) as acp.SessionConfigOption[];
      res.models = optionValues(opts, "model");
      res.modes = optionValues(opts, "mode");
      const legacy = s as { models?: { availableModels?: { modelId: string }[] }; modes?: { availableModes?: { id: string }[] } };
      if (!res.models.length && legacy.models?.availableModels) res.models = legacy.models.availableModels.map((m) => m.modelId);
      if (!res.modes.length && legacy.modes?.availableModes) res.modes = legacy.modes.availableModes.map((m) => m.id);
      if (caps?.sessionCapabilities?.close) await proc.agent.request("session/close", { sessionId: s.sessionId }).catch(() => undefined);
    } catch (e) {
      // 没登录时 session/new 会报 auth_required：握手是通的，提示去登录
      if (!res.needsAuth?.length) throw e;
    }
    res.ok = true;
  };
  try {
    await Promise.race([
      run(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${timeoutMs / 1000} 秒内没有完成握手：命令可能不对，或者它不是 ACP 模式`)), timeoutMs).unref()),
    ]);
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
  } finally {
    await proc.dispose(500).catch(() => undefined);
    res.ms = Date.now() - t0;
  }
  return res;
}

function optionValues(opts: acp.SessionConfigOption[], category: string): string[] {
  const o = findOption(opts, category);
  return o ? selectValues(o) : [];
}

// 通用 ACP 智能体：任何会说 Agent Client Protocol 的命令行工具（Gemini CLI、OpenCode、Qwen Code、Goose…）都能接进群。
// 只存命令和参数，不存环境变量：要 Key 的工具请在系统环境变量或它自己的登录里配好。

/** 自定义 ACP 智能体的 provider id 前缀：不会和 claude / codex / agy / api- 混淆 */
export const ACP_PROVIDER_PREFIX = "acp-";

export function isAcpProviderId(id: string): boolean {
  return id.startsWith(ACP_PROVIDER_PREFIX);
}

export interface AcpAgentConfig {
  id: string;
  name: string;
  /** 可执行文件或命令名（Windows 上 .cmd 包装脚本也行） */
  command: string;
  args: string[];
  /** 你手填或测试时读到的模型；空表示只用它自己的默认模型 */
  models: string[];
  createdAt: number;
}

export interface AcpAgentInput {
  id?: string;
  name: string;
  command: string;
  args: string[];
  models: string[];
}

/** 「测试启动」的结果：只握手、开一个空会话读能力，不发提示，不花额度 */
export interface AcpTestResult {
  ok: boolean;
  ms: number;
  agentName?: string;
  agentVersion?: string;
  protocolVersion?: number;
  /** 能接 HTTP MCP：接不上就没有群聊工具，不能当成员 */
  httpMcp: boolean;
  /** 能接着上次的会话 */
  resume: boolean;
  /** 能加系统提示（否则群规则拼在第一轮提示前） */
  systemPrompt: boolean;
  /** 会话里报出来的模型（有的话） */
  models: string[];
  /** 会话里报出来的模式 */
  modes: string[];
  /** 需要先登录 */
  needsAuth?: string[];
  error?: string;
}

/** 常见写法，仅供参考：以各 CLI 自己的文档为准 */
export const ACP_PRESETS: { name: string; command: string; args: string[] }[] = [
  { name: "Gemini CLI", command: "gemini", args: ["--experimental-acp"] },
  { name: "Qwen Code", command: "qwen", args: ["--experimental-acp"] },
  { name: "OpenCode", command: "opencode", args: ["acp"] },
  { name: "Goose", command: "goose", args: ["acp"] },
];

/** 把一行参数拆成数组：空格分隔，双引号或单引号包起来的算一个 */
export function parseArgs(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

/** parseArgs 的反向：有空白的参数加双引号 */
export function formatArgs(args: string[]): string {
  return args.map((a) => (a === "" || /[\s"']/.test(a) ? `"${a.replace(/"/g, "'")}"` : a)).join(" ");
}

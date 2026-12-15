import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** 群成员专用 CODEX_HOME 里，provider 的密钥通过这个环境变量交给子进程，不落盘 */
export const PROVIDER_KEY_ENV = "AIWG_CODEX_PROVIDER_KEY";

/** 从你的配置里只搬这些顶层键：够连上同一个 provider、用同一份模型表 */
const TOP_LEVEL_KEEP = new Set([
  "model",
  "model_provider",
  "model_catalog_json",
  "model_context_window",
  "model_auto_compact_token_limit",
  "openai_base_url",
]);
/** 整段搬过来的表（[windows] 的 sandbox 另行处理） */
const SECTIONS_KEEP = new Set(["windows", "features"]);
/**
 * Windows 沙箱：elevated 模式要在每个 CODEX_HOME 里做一次需要管理员权限的初始化，
 * 新 home 里没做过就会让所有命令失败。unelevated 不用初始化，实测仍能挡住只读成员写文件。
 */
const CLEAN_HOME_WINDOWS_SANDBOX = 'sandbox = "unelevated"';

export function userCodexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), ".codex");
}

export function tomlValue(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) return JSON.parse(v.match(/^"(?:[^"\\]|\\.)*"/)![0]) as string;
  if (v.startsWith("'")) return v.slice(1, v.indexOf("'", 1));
  return v.split("#")[0]!.trim();
}

/**
 * 干净模式的独立 CODEX_HOME：只有 provider 和模型表，没有 AGENTS.md、插件、MCP 服务器、通知钩子。
 * 内联的 experimental_bearer_token 换成 env_key，密钥只在启动时放进子进程环境变量。
 * 用默认 OpenAI 登录（auth.json）或 provider 带子表时返回 null，调用方退回 -c 覆盖方案。
 */
export function buildCleanCodexHome(sourceToml: string): { configToml: string; env: Record<string, string> } | null {
  const top: string[] = [];
  const providerLines: string[] = [];
  const kept = new Map<string, string[]>();
  let section: string | null = null;
  let providerName: string | undefined;
  let providerHasSubtables = false;
  const env: Record<string, string> = {};
  const providerHeader = () => (providerName ? `model_providers.${providerName}` : "\u0000");

  // 先找 model_provider（只看顶层）
  for (const line of sourceToml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const m = line.match(/^\s*model_provider\s*=\s*(.+)$/);
    if (m) providerName = tomlValue(m[1]!);
  }
  if (!providerName || providerName === "openai") return null;

  for (const line of sourceToml.split(/\r?\n/)) {
    const header = line.trim().match(/^\[(.+)\]$/)?.[1];
    if (header) {
      section = header.replace(/"/g, "");
      if (section.startsWith(providerHeader() + ".")) providerHasSubtables = true;
      continue;
    }
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const [, key, value] = kv as unknown as [string, string, string];
    if (section === null) {
      if (TOP_LEVEL_KEEP.has(key)) top.push(line.trim());
    } else if (SECTIONS_KEEP.has(section)) {
      if (section === "windows" && key === "sandbox") continue;
      kept.set(section, [...(kept.get(section) ?? []), line.trim()]);
    } else if (section === providerHeader()) {
      if (key === "experimental_bearer_token") {
        env[PROVIDER_KEY_ENV] = tomlValue(value);
        providerLines.push(`env_key = "${PROVIDER_KEY_ENV}"`);
      } else {
        providerLines.push(line.trim());
      }
    }
  }
  if (providerHasSubtables || providerLines.length === 0) return null;
  kept.set("windows", [CLEAN_HOME_WINDOWS_SANDBOX, ...(kept.get("windows") ?? [])]);

  const configToml = [
    "# 群匠自动生成：Codex 群成员的干净模式配置。每次启动成员都会重写，别手改。",
    "notify = []",
    ...top,
    "",
    `[model_providers.${providerName}]`,
    ...providerLines,
    "",
    ...[...kept].flatMap(([name, lines]) => [`[${name}]`, ...lines, ""]),
  ].join("\n");
  return { configToml, env };
}

/** 写出群成员专用 CODEX_HOME，返回要传给子进程的环境变量；不适用时返回 null */
export function prepareCleanCodexHome(dir = join(homedir(), ".ai-workgroup", "codex-home")): Record<string, string> | null {
  let source: string;
  try {
    source = readFileSync(join(userCodexHome(), "config.toml"), "utf8");
  } catch {
    return null;
  }
  const built = buildCleanCodexHome(source);
  if (!built) return null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.toml"), built.configToml, "utf8");
  return { CODEX_HOME: dir, ...built.env };
}

/**
 * 「干净模式」：从你的 Codex 配置里找出所有插件和 MCP 服务器，生成把它们关掉的 `-c` 覆盖。
 * 只读你的 config.toml，不改它；覆盖只对这个成员的 app-server 进程生效。
 */
export function cleanModeOverrides(keepMcp: string, configToml?: string): string[] {
  let text = configToml;
  if (text === undefined) {
    try {
      text = readFileSync(join(userCodexHome(), "config.toml"), "utf8");
    } catch {
      return [];
    }
  }
  const plugins = new Set<string>();
  const servers = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const header = line.trim().match(/^\[(.+)\]$/)?.[1];
    if (!header) continue;
    const plugin = header.match(/^plugins\."([^"]+)"$/)?.[1];
    if (plugin) plugins.add(plugin);
    // 只取顶层的 [mcp_servers.<name>]，跳过 [mcp_servers.<name>.env] 这类子表
    const server = header.match(/^mcp_servers\.("([^"]+)"|[A-Za-z0-9_-]+)$/);
    if (server) servers.add(server[2] ?? server[1]!);
  }
  servers.delete(keepMcp);
  // codex 的 -c 解析器按「.」切路径，不认 TOML 引号：带引号会生成一个名字里含引号的新条目。
  // 所以只能用裸键；名字里有「.」的条目无法用 -c 覆盖，只能跳过。
  const bare = (n: string) => /^[A-Za-z0-9_@-]+$/.test(n);
  return [
    ...[...plugins].filter(bare).map((p) => `plugins.${p}.enabled=false`),
    ...[...servers].filter(bare).map((s) => `mcp_servers.${s}.enabled=false`),
  ];
}

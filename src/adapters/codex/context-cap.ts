import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tomlValue, userCodexHome } from "./isolation.js";

/** 上限下 Codex 自动压缩的位置：窗口的 90%，和官方模型表的默认比例一致 */
const COMPACT_RATIO = 0.9;

export interface CodexLimits {
  /** 模型窗口：你配置里的 model_context_window，没有就看模型表；都没有时不知道 */
  window?: number;
  /** 自动压缩阈值：你配置里的 model_auto_compact_token_limit，没有就看模型表 */
  compact?: number;
}

/** config.toml 顶层（第一个 [表] 之前）的键值，值已去掉引号 */
export function topLevelValues(configToml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of configToml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (kv) out.set(kv[1]!, tomlValue(kv[2]!));
  }
  return out;
}

const int = (s: string | undefined): number | undefined => {
  const n = s === undefined ? NaN : Number(s.replace(/_/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
};

/** 从配置和模型表算出这个模型的窗口和压缩阈值；model 为空时用配置里的默认模型 */
export function codexLimits(configToml: string, catalogJson: string | undefined, model: string): CodexLimits {
  const top = topLevelValues(configToml);
  const slug = model || top.get("model") || "";
  let entry: { context_window?: number; auto_compact_token_limit?: number } | undefined;
  if (catalogJson && slug) {
    try {
      const data = JSON.parse(catalogJson) as { models?: { slug: string; context_window?: number; auto_compact_token_limit?: number }[] };
      entry = data.models?.find((m) => m.slug === slug);
    } catch {
      entry = undefined;
    }
  }
  const window = int(top.get("model_context_window")) ?? int(String(entry?.context_window ?? ""));
  const compact = int(top.get("model_auto_compact_token_limit")) ?? int(String(entry?.auto_compact_token_limit ?? ""));
  return { ...(window ? { window } : {}), ...(compact ? { compact } : {}) };
}

/**
 * 把窗口压到 cap 以内要追加的 `-c` 覆盖。只往小调：已知窗口不超过 cap 时什么都不加；
 * 不知道窗口时按 cap 设（官方登录时模型表不报窗口）。压缩阈值取 cap 的 90%，你自己设得更低的保留。
 */
export function capOverrides(limits: CodexLimits, cap: number | undefined): string[] {
  if (!cap || (limits.window && limits.window <= cap)) return [];
  const compact = Math.floor(cap * COMPACT_RATIO);
  return [
    `model_context_window=${cap}`,
    ...(limits.compact && limits.compact <= compact ? [] : [`model_auto_compact_token_limit=${compact}`]),
  ];
}

/** 读你的 ~/.codex/config.toml 和它指向的模型表（只读），算出要追加的覆盖；读不到配置时照样按 cap 设 */
export async function readCapOverrides(model: string, cap: number | undefined): Promise<string[]> {
  if (!cap) return [];
  const toml = await readFile(join(userCodexHome(), "config.toml"), "utf8").catch(() => "");
  const catalogPath = topLevelValues(toml).get("model_catalog_json");
  const catalog = catalogPath ? await readFile(catalogPath, "utf8").catch(() => undefined) : undefined;
  return capOverrides(codexLimits(toml, catalog, model), cap);
}

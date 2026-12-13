// 「带上我的插件、MCP 和技能」的成员会读你本机的全局配置。续用的旧会话里还是旧配置：
// 记下开会话时这些文件的内容指纹，之后变了就提醒「开新会话才生效」（SPEC 本机环境 · Astra 还在跑旧规则）。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { tr } from "../shared/i18n.js";

/** 这个接入方式在继承模式下会读的本机配置文件 */
export function personalConfigFiles(providerId: string): string[] {
  if (providerId === "codex") {
    const home = process.env.CODEX_HOME || join(homedir(), ".codex");
    return [join(home, "AGENTS.md"), join(home, "config.toml")];
  }
  if (providerId === "claude") {
    const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    return [join(home, "CLAUDE.md"), join(home, "settings.json")];
  }
  return [];
}

/** 按内容识别（sha256）。旧版存的是修改时间（数字），升级后由 runner 换成当时的指纹；0 表示文件不存在 */
export type ConfigStamp = Record<string, string | number>;

export function configStamp(files: string[]): ConfigStamp {
  const out: ConfigStamp = {};
  for (const f of files) {
    try {
      out[f] = createHash("sha256").update(readFileSync(f)).digest("hex");
    } catch {
      out[f] = 0;
    }
  }
  return out;
}

/** 和开会话时比，哪些文件变了（新建、删掉、改过） */
export function changedConfigFiles(before: ConfigStamp, now: ConfigStamp): string[] {
  return Object.keys(now).filter((f) => f in before && before[f] !== now[f]);
}

/** 显示用：把家目录写成 ~ */
export function tildePath(p: string): string {
  const h = homedir();
  return p.startsWith(h) ? `~${p.slice(h.length).replace(/\\/g, "/")}` : p;
}

/** 只读 CC Switch 的选中项和 CLI 实际配置。返回不可逆指纹，路径、站名、密钥均不进运行日志。 */
export function ccRoute(provider: string, inherit: boolean, home = homedir(), files = personalConfigFiles(provider)): string | undefined {
  if (provider !== "codex" && !(provider === "claude" && inherit)) return;
  const read = (path: string) => {
    try { return readFileSync(path, "utf8").replace(/^\uFEFF/, ""); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
  };
  try {
    const source = read(join(home, ".cc-switch", "settings.json"));
    if (source === undefined) return;
    const settings = JSON.parse(source);
    const id = settings[provider === "codex" ? "currentProviderCodex" : "currentProviderClaude"];
    if (typeof id !== "string" || !id) return;
    const raw = read(files[1]!);
    let fields: unknown;
    if (provider === "codex") {
      // 只看接入相关字段，改 AGENTS、界面设置、推理强度不会误切会话。
      fields = raw?.split(/\r?\n/).filter((line) =>
        /^\s*(model_provider|openai_base_url|base_url|wire_api|env_key|experimental_bearer_token|requires_openai_auth|http_headers|env_http_headers)\s*=/.test(line));
    } else {
      const config = raw === undefined ? {} : JSON.parse(raw);
      fields = [config.apiKeyHelper, Object.entries(config.env ?? {}).filter(([k]) =>
        /^(ANTHROPIC_|CLAUDE_CODE_USE_)/.test(k)).sort(([a], [b]) => a.localeCompare(b))];
    }
    return createHash("sha256").update(JSON.stringify([provider, id, settings.enableLocalProxy, fields])).digest("hex");
  } catch {
    throw new Error(tr("CC Switch 或 CLI 配置暂不可读，未发送。请等切换完成后再试", "CC Switch or CLI config can't be read right now; not sent. Try again once the switch finishes."));
  }
}

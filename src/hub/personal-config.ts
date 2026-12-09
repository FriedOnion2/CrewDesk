// 「带上我的插件、MCP 和技能」的成员会读你本机的全局配置。续用的旧会话里还是旧配置：
// 记下开会话时这些文件的修改时间，之后变了就提醒「开新会话才生效」（SPEC 本机环境 · Astra 还在跑旧规则）。
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

/** 每个文件的修改时间（毫秒，不存在记 0） */
export type ConfigStamp = Record<string, number>;

export function configStamp(files: string[]): ConfigStamp {
  const out: ConfigStamp = {};
  for (const f of files) {
    try {
      out[f] = Math.floor(statSync(f).mtimeMs);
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

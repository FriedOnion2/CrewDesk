import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

/**
 * 群匠不再自带 Claude Code（一份 381 MB），改用你电脑上装的 `claude`，跟 Codex、Antigravity 一样。
 *
 * 找的顺序：环境变量 AIWG_CLAUDE_BIN → PATH 上的 claude.exe → 原生安装的默认位置 ~/.local/bin →
 * npm 全局安装的 @anthropic-ai/claude-code → 开发时 node_modules 里 SDK 的平台包。
 *
 * 版本：SDK 默认经 stdin 把 MCP 服务器交给 Claude Code（--await-initialize），这要 2.1.326 起；
 * 更旧的版本改走命令行参数（mcpServersDelivery: "argv"），照样能用，同时提示你更新。
 */
export interface ClaudeInstall {
  path: string;
  /** `claude --version` 读到的版本；读不到是 null */
  version: string | null;
  /** SDK 适配的版本（它自带的那份 Claude Code 的版本） */
  wanted: string | null;
  /** 不支持经 stdin 收 MCP 配置，要走命令行参数 */
  legacyMcp: boolean;
  how: string;
}

/** SDK 经 stdin 发 MCP 配置要求的最低版本（见 SDK 的报错文字） */
export const STDIN_MCP_MIN = "2.1.326";

const exeName = process.platform === "win32" ? "claude.exe" : "claude";

function candidates(): { path: string; how: string }[] {
  const out: { path: string; how: string }[] = [];
  const forced = process.env.AIWG_CLAUDE_BIN;
  if (forced) out.push({ path: forced, how: "AIWG_CLAUDE_BIN" });
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean);
  for (const d of dirs) out.push({ path: join(d, exeName), how: "PATH" });
  // 从开始菜单启动时 PATH 可能还没刷新，原生安装器的默认位置单独看一眼
  out.push({ path: join(homedir(), ".local", "bin", exeName), how: "~/.local/bin" });
  for (const d of dirs) {
    const pkg = join(d, "node_modules", "@anthropic-ai", "claude-code");
    out.push({ path: join(pkg, "bin", exeName), how: "npm" });
    out.push({ path: join(pkg, "cli.js"), how: "npm" });
  }
  try {
    const pkg = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
    // 打包后平台包不再带进去；开发时还在 node_modules 里（asar 里的文件子进程也跑不了）
    if (!pkg.includes("app.asar")) out.push({ path: join(dirname(pkg), exeName), how: "SDK 平台包" });
  } catch {
    // 没有平台包
  }
  return out;
}

export function sdkClaudeVersion(): string | null {
  try {
    // SDK 的 exports 没放出 package.json：从入口文件所在目录读
    const entry = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk");
    const pkg = JSON.parse(readFileSync(join(dirname(entry), "package.json"), "utf8")) as { claudeCodeVersion?: string };
    return pkg.claudeCodeVersion ?? null;
  } catch {
    return null;
  }
}

/** a < b 返回负数；只比数字段 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

function readVersion(path: string): Promise<string | null> {
  const [cmd, args] = path.endsWith(".js") ? [process.execPath, [path, "--version"]] : [path, ["--version"]];
  const env = { ...process.env, ...(path.endsWith(".js") && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) };
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: 15_000, windowsHide: true, env }, (err, stdout) => {
        resolve(err ? null : (/\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null));
      });
    } catch {
      // 不是能运行的程序（Windows 上 spawn 会直接抛）
      resolve(null);
    }
  });
}

let cached: Promise<ClaudeInstall> | undefined;

/** fresh：重新找一遍（你刚装好或更新了 claude 后点「重新获取」） */
export function findClaude(fresh = false): Promise<ClaudeInstall> {
  if (fresh) cached = undefined;
  cached ??= (async () => {
    const hit = candidates().find((c) => existsSync(c.path));
    if (!hit) {
      throw new Error("没找到 Claude Code：先装好它（https://claude.com/claude-code ，装完在终端能运行 claude），再点「重新获取」。也可以用环境变量 AIWG_CLAUDE_BIN 指定 claude.exe 的位置。");
    }
    const version = await readVersion(hit.path);
    return {
      path: hit.path,
      version,
      wanted: sdkClaudeVersion(),
      legacyMcp: !version || compareVersions(version, STDIN_MCP_MIN) < 0,
      how: hit.how,
    };
  })();
  // 没找到时不缓存：你装好之后点「重新获取」就能用
  cached.catch(() => (cached = undefined));
  return cached;
}

/** 测试用 */
export function resetClaudeCache(): void {
  cached = undefined;
}

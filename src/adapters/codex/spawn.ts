import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import type { CliInfo } from "../../shared/types.js";
import { cliInfo, pickNewest, type CliCandidate, type Versioned } from "../cli-pick.js";

/**
 * 找到真正的 codex 可执行文件。
 *
 * Windows 上 PATH 里的 `codex` 是 npm 生成的 shim（codex.ps1 / codex.cmd / 无扩展名 sh 脚本），
 * 它们都只是 `node <prefix>/node_modules/@openai/codex/bin/codex.js`，而 codex.js 再去
 * `@openai/codex-win32-x64/vendor/<triple>/bin/codex.exe` 拉起原生二进制、stdio: "inherit"。
 * 经过 shim 有三个问题：.ps1/.cmd 不能不经 shell 直接 spawn；多一层 node 进程；
 * cmd.exe 会搅乱参数里的引号（-c model="..." 这种 TOML 值）。
 *
 * 选择：沿 PATH 找到 shim 所在目录，按 codex.js 自己的规则（require.resolve 平台包，失败则回落到包内 vendor/）
 * 定位 codex.exe，直接 spawn 它（无 shell，stdio 管道）。并补上 codex.js 会注入的两个环境变量。
 * 找不到原生二进制时回落为 `node codex.js`（codex.js 在 Windows 上用 inherit 把我们的管道原样交给子进程）。
 * 可用环境变量 AIWG_CODEX_BIN 强制指定可执行文件。
 *
 * 本机常常不止一份 codex（别的软件自带一份旧的排在 PATH 前面、npm 装了一份、官方桌面版里还有一份）：
 * findCodex() 把它们都找出来、读版本、用最新的。每次启动和每次刷新模型列表都会重新找。
 */
export interface CodexCommand {
  command: string;
  prefixArgs: string[];
  env: Record<string, string>;
  /** 人类可读的说明，出错时带上 */
  how: string;
}

const TRIPLES: Record<string, string> = {
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

let cached: CodexCommand | undefined;

/** 已经用 findCodex() 挑好就用挑好的；还没挑（极少：模型列表还没读过就开会话）时按 PATH 顺序找第一份 */
export function resolveCodexCommand(): CodexCommand {
  if (picked) return picked.pick;
  if (cached) return cached;
  cached = resolveFirst();
  return cached;
}

type CodexCandidate = CliCandidate & CodexCommand;
let picked: { pick: Versioned<CodexCandidate>; all: Versioned<CodexCandidate>[] } | undefined;
let finding: Promise<{ pick: Versioned<CodexCandidate>; all: Versioned<CodexCandidate>[] }> | undefined;

/** 找本机所有的 codex，用版本最新的那份。fresh：重新找（启动时、点刷新时） */
export function findCodex(fresh = false): Promise<{ pick: Versioned<CodexCandidate>; all: Versioned<CodexCandidate>[] }> {
  if (fresh) finding = undefined;
  finding ??= (async () => {
    const forced = process.env.AIWG_CODEX_BIN;
    const list = forced ? [{ path: forced, how: "AIWG_CODEX_BIN", command: forced, prefixArgs: [], env: {} }] : await codexCandidates();
    const r = await pickNewest(list);
    if (!r) throw new Error("找不到 codex：PATH 上没有 codex，npm 全局也没装 @openai/codex，也没找到 Codex 桌面版。装好后点「刷新模型」，或设置 AIWG_CODEX_BIN。");
    picked = r;
    return r;
  })();
  finding.catch(() => (finding = undefined));
  return finding;
}

/** 给「模型与接入」看；还没找过就找一次 */
export async function codexCliInfo(): Promise<CliInfo | null> {
  const r = await findCodex().catch(() => null);
  return r ? cliInfo(r) : null;
}

/** 测试用 */
export function resetCodexCache(): void {
  cached = undefined;
  picked = undefined;
  finding = undefined;
}

/** 一个装 codex 的目录（PATH 上的、npm 前缀）里能找到的 codex */
function candidatesInDir(dir: string, how: string): CodexCandidate[] {
  const out: CodexCandidate[] = [];
  // 原生安装（例如独立安装包）直接把 codex.exe 放在目录里
  const direct = join(dir, "codex.exe");
  if (existsSync(direct)) out.push({ path: direct, how, command: direct, prefixArgs: [], env: {} });
  // npm 全局安装：shim 在 <prefix>，包在 <prefix>/node_modules/@openai/codex
  const hasShim = ["codex.ps1", "codex.cmd", "codex"].some((n) => existsSync(join(dir, n)));
  const pkgRoot = join(dir, "node_modules", "@openai", "codex");
  if (!hasShim || !existsSync(join(pkgRoot, "package.json"))) return out;
  const env = { CODEX_MANAGED_PACKAGE_ROOT: pkgRoot, CODEX_MANAGED_BY_NPM: "1" };
  const triple = TRIPLES[`${process.platform}-${process.arch}`];
  if (triple) {
    const exes: string[] = [];
    try {
      const req = createRequire(join(pkgRoot, "package.json"));
      const platPkg = req.resolve(`@openai/codex-win32-${process.arch}/package.json`);
      exes.push(join(dirname(platPkg), "vendor", triple, "bin", "codex.exe"));
    } catch {
      // 平台包不在 node 解析路径里，试包内 vendor/
    }
    exes.push(join(pkgRoot, "vendor", triple, "bin", "codex.exe"));
    const exe = exes.find((c) => existsSync(c));
    if (exe) {
      out.push({ path: exe, how: `${how}（npm）`, command: exe, prefixArgs: [], env });
      return out;
    }
  }
  const nodeExe = existsSync(join(dir, "node.exe")) ? join(dir, "node.exe") : process.execPath;
  const js = join(pkgRoot, "bin", "codex.js");
  const asNode: Record<string, string> = nodeExe === process.execPath && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};
  out.push({ path: js, how: `${how}（npm）`, command: nodeExe, prefixArgs: [js], env: { ...env, ...asNode } });
  return out;
}

async function codexCandidates(): Promise<CodexCandidate[]> {
  if (process.platform !== "win32") {
    const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
    return dirs.map((d) => join(d, "codex")).filter((p) => existsSync(p)).map((p) => ({ path: p, how: "PATH", command: p, prefixArgs: [], env: {} }));
  }
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean);
  const out = dirs.flatMap((d) => candidatesInDir(d, `PATH：${d}`));
  // npm 全局前缀不在 PATH 上（从开始菜单启动时 PATH 可能还没刷新）
  if (process.env.APPDATA) out.push(...candidatesInDir(join(process.env.APPDATA, "npm"), "npm 全局"));
  // 官方桌面版（应用商店安装）里自带的 codex.exe
  for (const loc of await desktopCodexDirs()) {
    const exe = join(loc, "app", "resources", "codex.exe");
    out.push({ path: exe, how: "Codex 桌面版", command: exe, prefixArgs: [], env: {} });
  }
  return out;
}

/** 应用商店装的 Codex 桌面版在 WindowsApps 里，那个目录列不出来，只能问系统它装在哪 */
function desktopCodexDirs(): Promise<string[]> {
  return new Promise((done) => {
    try {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", "Get-AppxPackage -Name 'OpenAI.Codex' | ForEach-Object { $_.InstallLocation }"],
        { timeout: 15_000, windowsHide: true },
        (err, stdout) => done(err ? [] : stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)),
      );
    } catch {
      done([]);
    }
  });
}

function resolveFirst(): CodexCommand {
  const forced = process.env.AIWG_CODEX_BIN;
  if (forced) return { command: forced, prefixArgs: [], env: {}, how: `AIWG_CODEX_BIN=${forced}` };
  if (process.platform !== "win32") return { command: "codex", prefixArgs: [], env: {}, how: "codex on PATH" };

  const triple = TRIPLES[`${process.platform}-${process.arch}`];
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    // 原生安装（例如独立安装包）直接把 codex.exe 放在 PATH 上
    const direct = join(dir, "codex.exe");
    if (existsSync(direct)) return { command: direct, prefixArgs: [], env: {}, how: direct };

    // npm 全局安装：shim 在 <prefix>，包在 <prefix>/node_modules/@openai/codex
    const hasShim = ["codex.ps1", "codex.cmd", "codex"].some((n) => existsSync(join(dir, n)));
    const pkgRoot = join(dir, "node_modules", "@openai", "codex");
    if (!hasShim || !existsSync(join(pkgRoot, "package.json"))) continue;

    const env = { CODEX_MANAGED_PACKAGE_ROOT: pkgRoot, CODEX_MANAGED_BY_NPM: "1" };
    if (triple) {
      const candidates: string[] = [];
      try {
        const req = createRequire(join(pkgRoot, "package.json"));
        const platPkg = req.resolve(`@openai/codex-win32-${process.arch}/package.json`);
        candidates.push(join(dirname(platPkg), "vendor", triple, "bin", "codex.exe"));
      } catch {
        // 平台包不在 node 解析路径里，试包内 vendor/
      }
      candidates.push(join(pkgRoot, "vendor", triple, "bin", "codex.exe"));
      const exe = candidates.find((c) => existsSync(c));
      if (exe) return { command: exe, prefixArgs: [], env, how: exe };
    }
    // 回落：node codex.js（优先 shim 同目录的 node.exe，和 codex.ps1 的做法一致）
    const nodeExe = existsSync(join(dir, "node.exe")) ? join(dir, "node.exe") : process.execPath;
    const js = join(pkgRoot, "bin", "codex.js");
    // 在 Electron 里 execPath 是应用自己：要让它当 node 用，不然会再开一个应用窗口
    const asNode: Record<string, string> = nodeExe === process.execPath && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};
    return { command: nodeExe, prefixArgs: [js], env: asNode, how: `${nodeExe} ${js}` };
  }
  throw new Error("找不到 codex：PATH 上既没有 codex.exe，也没有 npm 安装的 @openai/codex。可设置 AIWG_CODEX_BIN。");
}

export function spawnCodex(
  args: string[],
  opts: { cwd: string; env?: Record<string, string> },
): ChildProcessWithoutNullStreams {
  const cmd = resolveCodexCommand();
  return spawn(cmd.command, [...cmd.prefixArgs, ...args], {
    cwd: opts.cwd,
    env: { ...process.env, ...cmd.env, ...opts.env, NO_COLOR: "1" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

/** Windows 上 child.kill() 只结束 codex.exe 本身，它拉起的 MCP 子进程（cmd/npx/node）会成孤儿，所以按进程树结束。 */
export function killTree(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") {
    const k = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    k.on("error", () => child.kill());
  } else {
    child.kill("SIGTERM");
  }
}

// 本机装了好几份同一个 CLI 时（比如别的软件自带一份旧的 codex 排在 PATH 前面）：都读一遍版本，用最新的。
// 每次启动、每次在「模型与接入」里点刷新都会重新找一遍，所以你更新了 CLI 之后重启群匠就会换上新的。
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { CliInfo } from "../shared/types.js";

export interface CliCandidate {
  /** 用来判断存在和去重的文件 */
  path: string;
  /** 从哪儿找到的：PATH、npm、桌面版… */
  how: string;
  /** 真正要运行的命令；不给就是 path（node codex.js 这种情况 command 是 node） */
  command?: string;
  prefixArgs?: string[];
  env?: Record<string, string>;
}

export type Versioned<C extends CliCandidate> = C & { version: string | null };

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

/** `<cli> --version` 里的第一个 x.y.z；跑不了或读不到是 null */
export function readCliVersion(c: CliCandidate, timeoutMs = 15_000): Promise<string | null> {
  const js = !c.command && c.path.endsWith(".js");
  const cmd = c.command ?? (js ? process.execPath : c.path);
  const args = [...(c.prefixArgs ?? (js ? [c.path] : [])), "--version"];
  const asNode = cmd === process.execPath && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};
  return new Promise((done) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, env: { ...process.env, ...c.env, ...asNode } }, (err, stdout) => {
        done(err ? null : (/\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null));
      });
    } catch {
      // 不是能运行的程序（Windows 上 spawn 会直接抛）
      done(null);
    }
  });
}

/**
 * 在存在的候选里挑版本最新的；版本一样时按候选顺序（PATH 靠前的优先）。都读不到版本时用第一个。
 * 没有任何候选存在时返回 null。
 */
export async function pickNewest<C extends CliCandidate>(
  candidates: C[],
  read: (c: C) => Promise<string | null> = readCliVersion,
): Promise<{ pick: Versioned<C>; all: Versioned<C>[] } | null> {
  const seen = new Set<string>();
  const found = candidates.filter((c) => {
    const key = resolve(c.path).toLowerCase();
    if (seen.has(key) || !existsSync(c.path)) return false;
    seen.add(key);
    return true;
  });
  if (!found.length) return null;
  const versions = await Promise.all(found.map((c) => read(c).catch(() => null)));
  const all = found.map((c, i) => ({ ...c, version: versions[i] ?? null }));
  let pick = all[0]!;
  for (const c of all.slice(1)) {
    if (c.version && (!pick.version || compareVersions(c.version, pick.version) > 0)) pick = c;
  }
  return { pick, all };
}

/** 给「模型与接入」看的：用的是哪份、版本多少、本机还有哪些 */
export function cliInfo<C extends CliCandidate>(r: { pick: Versioned<C>; all: Versioned<C>[] }): CliInfo {
  return {
    path: r.pick.path,
    version: r.pick.version,
    how: r.pick.how,
    others: r.all.filter((c) => c !== r.pick).map((c) => ({ path: c.path, version: c.version, how: c.how })),
  };
}

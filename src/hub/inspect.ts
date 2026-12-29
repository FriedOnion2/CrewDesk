import { realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { Findings, Advice } from "../main/local-triage.js";
import { scan, stamp } from "./assets.js";

export type FileRow = {
  path: string;
  size: number;
  sha256?: string;
  error?: string;
};
export async function inspectProject(dir: string, active = () => true) {
  const root = await realpath(dir);
  const files = await scan(root);
  if (files.reduce((n, x) => n + x.size, 0) > 64 * 1024 ** 3)
    throw Error("超过 64 GiB，请按任务分批检查");
  const rows: FileRow[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      if (cursor % 32 === 0 && !active()) throw Error("检查取消");
      const i = cursor++,
        f = files[i]!;
      try {
        const checked = await stamp(root, { path: f.path, input: false });
        rows[i] = { path: f.path, size: checked.size, sha256: checked.sha256 };
      } catch (e) {
        rows[i] = {
          path: f.path,
          size: f.size,
          error: (e as Error).message.replace(f.path + " · ", "").slice(0, 100),
        };
      }
    }
  };
  await Promise.all([worker(), worker()]);
  if (!active()) throw Error("检查取消");
  const latest = await scan(root);
  if (JSON.stringify(latest) !== JSON.stringify(files))
    throw Error("检查期间目录变化，请重查");
  const hash = createHash("sha256");
  for (const row of rows) hash.update(JSON.stringify(row) + "\n");
  return { rows, version: hash.digest("hex") };
}
export function auditSummary(
  report: Awaited<ReturnType<typeof inspectProject>>,
) {
  const issues = report.rows.filter((r) => r.error);
  return {
    total: report.rows.length,
    failed: issues.length,
    passed: report.rows.length - issues.length,
    version: report.version,
    examples: issues.slice(0, 6).map((x) => [x.path.slice(0, 180), x.error]),
  };
}
export function auditIntent(text: string) {
  if (/[@\r\n]/.test(text)) return;
  if (
    /^(?:请|帮我)?(?:做一次|运行)?(?:项目文件体检|检查项目文件完整性|检查项目文件的完整性|检查全部项目文件)[。！!？?]?$/.test(
      text,
    )
  )
    return { project: true } as const;
  const m =
    /^(?:请|帮我)?(?:检查|复查|核验|复核)\s*(?:任务\s*)?(T-\d+)\s*(?:的)?(?:交付文件|成果文件)(?:是否通过|是否完整)?([，,]只回复通过或异常)?[。？?]?$/.exec(
      text,
    );
  if (m) return { project: false, code: m[1]!, brief: !!m[2] } as const;
}
export function findings(passed: number, errors: string[]): Findings {
  const facts = { passed, missing: 0, broken: 0, changed: 0 };
  for (const e of errors) {
    if (/ENOENT|ENOTDIR/.test(e)) facts.missing++;
    else if (/版本|换版|替换|变化/.test(e)) facts.changed++;
    else facts.broken++;
  }
  return facts;
}
export function recommendation(a: Advice | undefined, f: Findings) {
  if (!a) return "";
  const action = {
    restore: f.missing && "先补齐缺失文件",
    regenerate: f.broken && "先定位异常文件并核对来源",
    compare: f.changed && "先比较提交版本与当前文件",
    review: !f.broken && !f.missing && !f.changed && "继续核对内容和业务要求",
  }[a.next];
  return action
    ? "\n本地 Qwen 建议" +
        action +
        "（输入 " +
        a.input +
        "，输出 " +
        a.output +
        " Token）。"
    : "";
}

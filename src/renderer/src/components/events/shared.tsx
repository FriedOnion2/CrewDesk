import { plural, tr } from "../../../../shared/i18n.js";
import type { Discussion, Member, ProviderView, Role, Task, TaskStatus, Topic } from "../../../../shared/types.js";
import { cx, memberColor, providerLabel } from "../../util";
import { ICheck, IX } from "../icons";
import type { DLine } from "../../../../shared/diff.js";

/** 渲染事件需要的上下文 */
export interface EvCtx {
  groupId: string;
  hostId: string | null;
  members: Member[];
  providers: ProviderView[];
  roles: Role[];
  tasks: Task[];
  discussions: Discussion[];
  topics: Topic[];
  /** 用来高亮的 @ 目标名（长的在前） */
  names: string[];
}

export function whoOf(memberId: string | null, ctx: EvCtx, nullName = tr("你", "You")) {
  if (memberId === null) return { name: nullName, color: "var(--accent)", sub: "", member: null as Member | null };
  const m = ctx.members.find((x) => x.id === memberId) ?? null;
  if (!m) return { name: tr("未知成员", "Unknown member"), color: "#5f6670", sub: "", member: null };
  return {
    name: m.name,
    color: memberColor(m, ctx.members),
    sub: `${providerLabel(ctx.providers, m.providerId)} · ${m.model}`,
    member: m,
  };
}

/** 从统计文字里取出 +N / −N */
export function parseStat(text: string | undefined): { add: number; del: number } | null {
  if (!text) return null;
  const a = /[+＋](\d+)/.exec(text);
  const d = /[-−](\d+)/.exec(text);
  if (!a && !d) return null;
  return { add: Number(a?.[1] ?? 0), del: Number(d?.[1] ?? 0) };
}

/** +N −N 和五格比例条 */
export function DiffStat({ add, del, bar = true }: { add: number; del: number; bar?: boolean }) {
  const total = add + del;
  const blocks = 5;
  const addN = total === 0 ? 0 : Math.round((add / total) * blocks);
  const delN = total === 0 ? 0 : Math.min(blocks - addN, Math.round((del / total) * blocks) || (del > 0 ? 1 : 0));
  return (
    <span className="dstat" title={tr(`新增 ${add} 行，删除 ${del} 行`, `${plural(add, "line")} added, ${plural(del, "line")} removed`)}>
      <span className="add">+{add}</span>
      <span className="del">−{del}</span>
      {bar && (
        <span className="dbar" aria-hidden="true">
          {Array.from({ length: blocks }, (_, i) => (
            <i key={i} className={i < addN ? "a" : i < addN + delN ? "d" : undefined} />
          ))}
        </span>
      )}
    </span>
  );
}

/** 任务状态图标：空圈 / 半圈 / 带点圈 / 叉 / 勾 */
export function TaskStatusIcon({ status, size = 14 }: { status: TaskStatus; size?: number }) {
  return (
    <span className={cx("tsi", `tsi-${status}`)} style={{ width: size, height: size }} aria-hidden="true">
      {status === "done" ? <ICheck size={size - 4} /> : status === "blocked" ? <IX size={size - 4} /> : null}
    </span>
  );
}

export function DiffTable({ lines }: { lines: DLine[] }) {
  return (
    <div className="dt-wrap">
      <table className="dt">
        <tbody>
          {lines.map((l, i) =>
            l.t === "hunk" || l.t === "note" ? (
              <tr key={i} className={`dt-${l.t}`}>
                <td className="ln" />
                <td className="ln" />
                <td className="code" colSpan={1}>
                  {l.text}
                </td>
              </tr>
            ) : (
              <tr key={i} className={`dt-${l.t}`}>
                <td className="ln">{l.o ?? ""}</td>
                <td className="ln">{l.n ?? ""}</td>
                <td className="code">
                  <span className="sign">{l.t === "add" ? "+" : l.t === "del" ? "−" : " "}</span>
                  {l.text || " "}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}


import { useMemo, useState } from "react";
import { changesTitle, type ApprovalPayload, type ArtifactPayload, type GroupEvent } from "../../../../shared/types.js";
import { confirmDialog, hub, patchEventLocally } from "../../actions";
import { cx, fmtFull, fmtHM, globMatch } from "../../util";
import { Badge } from "../common";
import { IAlert, IBranch, ICheck, IChevronRight, IDiff, IDoc, IErrorCircle, IMerge, IRefresh, IShield, ISpinner, IUndo, IX } from "../icons";
import { CopyButton } from "../Markdown";
import { DiffStat, DiffTable, parseStat, type EvCtx } from "./shared";
import { parseDiff } from "../../../../shared/diff.js";
import { DiffReview } from "./DiffReview";

const OUT_OF_SCOPE = /^注意：改动超出了.*?负责范围[：:]\s*(.+)$/;

export function ArtifactCard({ ev, ctx }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as ArtifactPayload;
  const [openFiles, setOpenFiles] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<null | "merge" | "recheck" | "undo" | "redo">(null);
  const [reviewing, setReviewing] = useState(false);
  const isDiff = p.type === "diff";
  const merged = p.mergedAt !== undefined;
  const reverted = merged && p.revertedAt !== undefined;
  // 同一分支后来交了新卡：新卡已包含这张的改动，这张只留作记录
  const superseded = !merged && p.supersededBy !== undefined;
  const files = useMemo(() => (isDiff && p.diff ? parseDiff(p.diff, p.path) : []), [isDiff, p.diff, p.path]);
  const member = ctx.members.find((m) => m.id === ev.memberId);

  // 备注里 Hub 加的「超出负责范围」单独拿出来做成警示行
  const noteLines = (p.note ?? "").split("\n");
  const scopeLine = noteLines.map((l) => OUT_OF_SCOPE.exec(l.trim())).find(Boolean);
  const outside = new Set(scopeLine ? scopeLine[1]!.split(/[、,，]\s*/).map((s) => s.trim()) : []);
  if (!scopeLine && member && member.scopeGlobs.length) {
    for (const f of files) if (!member.scopeGlobs.some((g) => globMatch(f.path, g))) outside.add(f.path);
  }
  const note = noteLines.filter((l) => !OUT_OF_SCOPE.test(l.trim())).join("\n").trim();

  // diff 没被截断时用逐行统计（和下面的文件列表对得上），否则用 Hub 给的统计
  const truncated = (p.diff ?? "").includes("diff 太长");
  const parsed = files.length ? { add: files.reduce((a, f) => a + f.add, 0), del: files.reduce((a, f) => a + f.del, 0) } : null;
  const stat = (!truncated && parsed) || parseStat(p.stat) || parsed;
  const conflict = !merged && !superseded && p.mergeCheck === "conflict";
  const conflictSet = new Set(p.conflictFiles ?? []);

  const run = async (kind: "merge" | "recheck" | "undo" | "redo") => {
    if (kind === "undo" || kind === "redo") {
      const ok = await confirmDialog(
        kind === "undo"
          ? {
              title: "撤回这次合并？",
              message: `会在你项目当前的分支上加一个反向提交，把「${p.title}」带进来的改动撤掉；历史不改写，之后还能点「重新合并」找回。项目目录里有没提交的改动、或之后又改过同样的地方时会失败并退回原样。`,
              okText: "撤回合并",
              danger: true,
            }
          : { title: "重新合并？", message: `把撤回的「${p.title}」的改动重新加回你的分支（再加一个提交）。`, okText: "重新合并" },
      );
      if (!ok) return;
    }
    setBusy(kind);
    try {
      const updated = await hub(
        kind === "merge" ? "mergeArtifact" : kind === "recheck" ? "recheckArtifact" : kind === "undo" ? "undoMerge" : "redoMerge",
        ev.id,
      );
      patchEventLocally(updated);
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(null);
    }
  };

  if (p.type === "changes") return <ChangesCard p={p} />;

  if (!isDiff) {
    return (
      <div className="card file-card">
        <span className="card-ico">
          <IDoc />
        </span>
        <div className="file-main">
          <div className="card-title">{p.title}</div>
          <div className="card-sub">
            <span className="mono">{p.path}</span>
            {p.type === "image" && <Badge tone="mute">图片</Badge>}
          </div>
          {p.note && <div className="card-note pre-line">{p.note}</div>}
        </div>
        <CopyButton text={p.path} label="复制路径" />
      </div>
    );
  }

  const allOpen = files.length > 0 && files.every((f) => openFiles[f.path]);
  return (
    <div className={cx("card diff-card", merged && !reverted && "merged", reverted && "reverted", superseded && "superseded", conflict && "conflict")} data-ev={ev.id}>
      <div className="card-head">
        <span className="card-ico">
          <IDiff />
        </span>
        <div className="card-head-main">
          <div className="card-title">{p.title}</div>
          <div className="card-sub">
            {p.branch && (
              <span className="branch" title="成员的分支 → 主分支">
                <IBranch size={12} />
                <span className="mono">{p.branch}</span>
              </span>
            )}
            <span>{files.length > 0 ? `${files.length} 个文件` : p.stat}</span>
          </div>
        </div>
        {stat && <DiffStat add={stat.add} del={stat.del} />}
      </div>

      {(note || outside.size > 0) && (
        <div className="card-sec">
          {note && <div className="card-note pre-line">{note}</div>}
          {outside.size > 0 && (
            <div className="inline-alert warn">
              <IAlert size={14} />
              <span>
                改动超出了{member ? ` ${member.name} ` : ""}声明的负责范围：
                {[...outside].map((f) => (
                  <code key={f}>{f}</code>
                ))}
              </span>
            </div>
          )}
        </div>
      )}

      {files.length > 0 && (
        <div className="files">
          {files.map((f) => {
            const open = !!openFiles[f.path];
            return (
              <div key={f.path} className={cx("file", open && "open")}>
                <button className="file-row" onClick={() => setOpenFiles((s) => ({ ...s, [f.path]: !open }))} aria-expanded={open}>
                  <span className="file-chev">
                    <IChevronRight size={14} />
                  </span>
                  <span className="file-path mono" title={f.path}>
                    {f.path}
                  </span>
                  {f.tag && <Badge tone="mute">{f.tag}</Badge>}
                  {conflictSet.has(f.path) && !merged && <Badge tone="bad">冲突</Badge>}
                  {outside.has(f.path) && <Badge tone="warn">超出范围</Badge>}
                  <span className="grow" />
                  <DiffStat add={f.add} del={f.del} />
                </button>
                {open && <DiffTable lines={f.lines} />}
              </div>
            );
          })}
        </div>
      )}

      {reviewing && <DiffReview ev={ev} ctx={ctx} initial={files} conflictSet={merged ? new Set() : conflictSet} outside={outside} onClose={() => setReviewing(false)} />}

      {p.mergeError && (
        <div className="card-sec">
          <div className="inline-alert bad">
            <IErrorCircle size={14} />
            <span>{p.mergeError}</span>
          </div>
        </div>
      )}

      <div className="card-foot">
        <div className="merge-state">
          {reverted ? (
            <span className="state-line mute" title={fmtFull(p.revertedAt!)}>
              <IUndo size={14} />
              合并已撤回 · {fmtHM(p.revertedAt!)}
              {p.revertCommit && <span className="mono"> · {p.revertCommit.slice(0, 7)}</span>}
            </span>
          ) : merged ? (
            <span className="state-line ok" title={fmtFull(p.mergedAt!)}>
              <IMerge size={14} />
              {p.mergedWith ? "随同一分支的另一张卡合并" : "已合并到主分支"} · {fmtHM(p.mergedAt!)}
            </span>
          ) : superseded ? (
            <span className="state-line mute">
              <IRefresh size={14} />
              已被同一分支的新改动卡取代，合并那张即可
            </span>
          ) : p.mergeCheck === "clean" ? (
            <span className="state-line ok">
              <ICheck size={14} />
              可以干净合并
            </span>
          ) : p.mergeCheck === "conflict" ? (
            <span className="state-line bad">
              <IX size={14} />
              有冲突{p.conflictFiles && p.conflictFiles.length > 0 ? ` · ${p.conflictFiles.length} 个文件` : ""}，先让成员解决
            </span>
          ) : (
            <span className="state-line mute">还没试合并</span>
          )}
        </div>
        <div className="btns">
          {files.length > 0 && (
            <button className="btn sm ghost" onClick={() => setOpenFiles(allOpen ? {} : Object.fromEntries(files.map((f) => [f.path, true])))}>
              {allOpen ? "收起改动" : "查看改动"}
            </button>
          )}
          {files.length > 0 && (
            <button className="btn sm" onClick={() => setReviewing(true)} title="按文件、按段看改动，逐段写意见发回给成员">
              审查改动
            </button>
          )}
          {superseded && (
            <button
              className="btn sm"
              onClick={() => document.querySelector(`[data-ev="${p.supersededBy}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
            >
              看新卡
            </button>
          )}
          {merged && !p.mergedWith && (p.mergeCommit || reverted) && (
            <button
              className={cx("btn sm", !reverted && "danger-ghost")}
              disabled={busy !== null}
              onClick={() => void run(reverted ? "redo" : "undo")}
              title={reverted ? "把撤回的改动重新加回来" : "加一个反向提交撤掉这次合并（不改写历史）"}
            >
              {busy === "undo" || busy === "redo" ? <ISpinner size={14} /> : reverted ? <IMerge size={14} /> : <IUndo size={14} />}
              {reverted ? "重新合并" : "撤回合并"}
            </button>
          )}
          {!merged && !superseded && (
            <>
              <button className="btn sm" disabled={busy !== null} onClick={() => void run("recheck")} title="重新试合并">
                {busy === "recheck" ? <ISpinner size={14} /> : <IRefresh size={14} />}
                重新检查
              </button>
              <button
                className="btn sm primary"
                disabled={busy !== null || conflict}
                title={conflict ? "有冲突，先让成员解决后重新检查" : "合并到主分支"}
                onClick={() => void run("merge")}
              >
                {busy === "merge" ? <ISpinner size={14} /> : <IMerge size={14} />}
                合并
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const CHANGE_LABEL = { added: "新建", modified: "修改", deleted: "删除" } as const;
const CHANGE_TONE = { added: "ok", modified: "info", deleted: "bad" } as const;

/** 不建仓库的群：成员这一轮直接在目录里改了哪些文件（已经生效，没有合并这一步） */
function ChangesCard({ p }: { p: ArtifactPayload }) {
  const files = p.files ?? [];
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, 8);
  const count = (c: "added" | "modified" | "deleted") => files.filter((f) => f.change === c).length;
  return (
    <div className="card changes-card">
      <div className="card-head">
        <span className="card-ico">
          <IDoc />
        </span>
        <div className="card-head-main">
          <div className="card-title">{changesTitle(p)}</div>
          <div className="card-sub" title="比较这一轮开始和结束时项目目录的快照得出：同一时间其他成员、你自己或别的程序改的也会算进来">
            {(["added", "modified", "deleted"] as const)
              .filter((c) => count(c) > 0)
              .map((c) => `${CHANGE_LABEL[c]} ${count(c)}`)
              .join(" · ")}
            <span>· 已直接写进项目目录 · 按前后快照比对，不一定都是这位成员写的</span>
          </div>
        </div>
        <CopyButton text={p.path} label="复制目录" />
      </div>
      {p.note && (
        <div className="card-sec">
          <div className="card-note pre-line">{p.note}</div>
        </div>
      )}
      <div className="files">
        {shown.map((f) => (
          <div key={f.path} className="file">
            <div className="file-row static">
              <span className={cx("file-path mono", f.change === "deleted" && "gone")} title={f.path}>
                {f.path}
              </span>
              <span className="grow" />
              <Badge tone={CHANGE_TONE[f.change]}>{CHANGE_LABEL[f.change]}</Badge>
            </div>
          </div>
        ))}
      </div>
      {files.length > 8 && (
        <div className="card-foot">
          <button className="btn sm ghost" onClick={() => setAll((v) => !v)}>
            {all ? "收起" : `还有 ${files.length - 8} 个文件`}
          </button>
        </div>
      )}
    </div>
  );
}

/** 已批准（含自动通过）的权限卡：连着的几张收成一行，点开再看 */
export function ApprovedGroup({ events, ctx }: { events: GroupEvent[]; ctx: EvCtx }) {
  const [open, setOpen] = useState(false);
  const ps = events.map((e) => e.payload as ApprovalPayload);
  const auto = ps.every((p) => p.auto);
  const verb = auto ? "自动通过" : "已批准";
  const label = ps.length === 1 ? `${verb}：${ps[0]!.action}` : `${verb} ${ps.length} 个权限请求：${ps.map((p) => p.action).join(" · ")}`;
  return (
    <div className={cx("approved-group", open && "open")}>
      <button className="approved-toggle" aria-expanded={open} title={open ? "收起" : "展开看详情"} onClick={() => setOpen((v) => !v)}>
        <ICheck size={12} className="approved-ico" />
        <span className="approved-label">{label}</span>
        <span className="approved-more">
          {open ? "收起" : "展开"}
          <IChevronRight size={12} />
        </span>
      </button>
      {open && (
        <div className="approved-cards">
          {events.map((e) => (
            <ApprovalCard key={e.id} ev={e} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ApprovalCard({ ev }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as ApprovalPayload;
  const [busy, setBusy] = useState<null | "allow" | "deny">(null);
  const decide = async (d: "allow" | "deny") => {
    setBusy(d);
    try {
      await hub("decideApproval", ev.id, d);
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(null);
    }
  };
  const decided = p.decision !== undefined;
  return (
    <div className={cx("card approval", !decided && "pending", p.decision)}>
      <div className="card-head">
        <span className="card-ico">{p.decision === "allow" ? <ICheck /> : p.decision === "deny" ? <IX /> : <IShield />}</span>
        <div className="card-head-main">
          <div className="card-title">
            {decided ? (p.decision === "allow" ? (p.auto ? "自动通过：" : "已批准：") : "已拒绝：") : "请求批准："}
            {p.action}
          </div>
          <div className="card-sub">
            {p.source === "cli" ? "CLI 自己的权限请求" : "成员通过 request_approval 申请"}
            {p.decidedAt && <span title={fmtFull(p.decidedAt)}> · {fmtHM(p.decidedAt)} {p.auto ? "群设置自动通过" : "决定"}</span>}
          </div>
        </div>
        {!decided && (
          <Badge tone="warn" dot>
            等你决定
          </Badge>
        )}
      </div>
      {p.detail && <pre className="approval-detail">{p.detail}</pre>}
      {!decided && (
        <div className="card-foot">
          <span className="foot-hint">成员在等这一步，批准后继续</span>
          <div className="btns">
            <button className="btn sm" disabled={busy !== null} onClick={() => void decide("deny")}>
              {busy === "deny" ? <ISpinner size={14} /> : <IX size={14} />}
              拒绝
            </button>
            <button className="btn sm primary" disabled={busy !== null} onClick={() => void decide("allow")}>
              {busy === "allow" ? <ISpinner size={14} /> : <ICheck size={14} />}
              批准
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

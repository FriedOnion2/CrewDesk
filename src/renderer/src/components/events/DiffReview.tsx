import { plural, tr } from "../../../../shared/i18n.js";
// 「审查改动」：左边按目录列出改了的文件，右边按段看 diff，每段可以写意见，最后一次 @ 回给成员。
import { useEffect, useMemo, useState } from "react";
import { fileTree, parseDiff, reviewMessage, hunkRange, type DFile, type ReviewComment, type TreeNode } from "../../../../shared/diff.js";
import type { ArtifactPayload, GroupEvent } from "../../../../shared/types.js";
import { confirmDialog, hub, toast } from "../../actions";
import { cx } from "../../util";
import { Badge, Modal } from "../common";
import { IChevronRight, IDoc, ISpinner } from "../icons";
import { DiffStat, DiffTable, type EvCtx } from "./shared";

export function DiffReview({
  ev,
  ctx,
  initial,
  conflictSet,
  outside,
  onClose,
}: {
  ev: GroupEvent;
  ctx: EvCtx;
  initial: DFile[];
  conflictSet: Set<string>;
  outside: Set<string>;
  onClose: () => void;
}) {
  const p = ev.payload as ArtifactPayload;
  const member = ctx.members.find((m) => m.id === ev.memberId);
  const cut = (p.diff ?? "").includes("diff 太长");
  const [files, setFiles] = useState<DFile[]>(initial);
  const [loading, setLoading] = useState(cut);
  const [stillCut, setStillCut] = useState(cut);
  const [sel, setSel] = useState<string | null>(initial[0]?.path ?? null);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [overall, setOverall] = useState("");
  const [sending, setSending] = useState(false);

  // 卡上的 diff 被截断：去取完整的
  useEffect(() => {
    if (!cut) return;
    let alive = true;
    hub("fullArtifactDiff", ev.id)
      .then((r) => {
        if (!alive) return;
        const parsed = parseDiff(r.diff, p.path);
        if (parsed.length) setFiles(parsed);
        setStillCut(r.truncated);
      })
      .catch(() => undefined)
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [cut, ev.id, p.path]);

  const tree = useMemo(() => fileTree(files.map((f) => f.path)), [files]);
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const file = sel ? byPath.get(sel) : undefined;
  const filled = Object.entries(comments).filter(([, t]) => t.trim());
  const countOf = (path: string) => filled.filter(([k]) => k.startsWith(`${path}#`)).length;

  const collect = (): ReviewComment[] =>
    filled
      .map(([key, text]) => {
        const i = key.lastIndexOf("#");
        const f = byPath.get(key.slice(0, i));
        const hunk = f?.hunks[Number(key.slice(i + 1))];
        return f && hunk ? { path: f.path, hunk, text } : null;
      })
      .filter((c): c is ReviewComment => c !== null)
      .sort((a, b) => files.findIndex((f) => f.path === a.path) - files.findIndex((f) => f.path === b.path));

  const send = async () => {
    if (!member) return;
    const list = collect();
    if (!list.length && !overall.trim()) return;
    setSending(true);
    try {
      await hub("sendMessage", ctx.groupId, ev.topicId, reviewMessage(member.name, p.title, list, overall));
      toast(tr(`已把 ${list.length} 条意见发给 ${member.name}`, `Sent ${plural(list.length, "comment")} to ${member.name}`), "info");
      onClose();
    } catch {
      /* 已弹 toast */
    } finally {
      setSending(false);
    }
  };

  const close = async () => {
    if (filled.length || overall.trim()) {
      const ok = await confirmDialog({
        title: tr("放弃写好的意见？", "Discard your comments?"),
        message: tr(`还有 ${filled.length} 条意见没发出去，关掉就没了。`, `${plural(filled.length, "comment")} not sent yet. Closing will discard them.`),
        okText: tr("放弃", "Discard"),
        danger: true,
      });
      if (!ok) return;
    }
    onClose();
  };

  const canSend = !!member && !member.removed && (filled.length > 0 || !!overall.trim());

  return (
    <Modal
      wide
      noAutoFocus
      className="diff-review"
      title={tr(`审查改动：${p.title}`, `Review changes: ${p.title}`)}
      subtitle={tr(
        `${files.length} 个文件 · ${member ? `${member.name} 的分支 ${p.branch ?? ""}` : p.branch ?? ""}。点某一段的「提意见」写下问题，最后一起发给它。`,
        `${plural(files.length, "file")} · ${member ? `${member.name}'s branch ${p.branch ?? ""}` : p.branch ?? ""}. Click "Comment" on a hunk to note an issue, then send them all together.`,
      )}
      onClose={() => void close()}
      footer={
        <>
          <input className="grow dr-overall" value={overall} placeholder={tr("总体意见（可选），比如：整体方向可以，下面几处改一下", "Overall comment (optional), e.g. The direction is fine; please fix the spots below")} onChange={(e) => setOverall(e.target.value)} />
          <button className="btn" onClick={() => void close()}>
            {tr("关闭", "Close")}
          </button>
          <button className="btn primary" disabled={!canSend || sending} onClick={() => void send()} title={member?.removed ? tr("它已经不在群里了", "This member has left the group") : undefined}>
            {sending
              ? tr("发送中…", "Sending…")
              : tr(
                  `发给 ${member?.name ?? "成员"}${filled.length ? `（${filled.length} 条）` : ""}`,
                  `Send to ${member?.name ?? "member"}${filled.length ? ` (${filled.length})` : ""}`,
                )}
          </button>
        </>
      }
    >
      <div className="dr-body">
        <nav className="dr-tree" aria-label={tr("改了的文件", "Changed files")}>
          {loading && (
            <div className="dr-loading">
              <ISpinner size={14} /> {tr("正在取完整的 diff…", "Fetching the full diff…")}
            </div>
          )}
          {tree.map((n) => (
            <TreeRow key={n.path} n={n} depth={0} sel={sel} onSel={setSel} byPath={byPath} conflictSet={conflictSet} outside={outside} countOf={countOf} />
          ))}
          {stillCut && !loading && <p className="hint dr-cut">{tr("diff 太大，后面的文件没列全。可以在项目目录里用 git 看完整改动。", "The diff is too large, so not every file is listed. Use git in the project directory to see all changes.")}</p>}
        </nav>
        <section className="dr-main">
          {!file ? (
            <p className="mute">{tr("左边选一个文件", "Pick a file on the left")}</p>
          ) : (
            <>
              <div className="dr-file-head">
                <span className="mono">{file.path}</span>
                {file.tag && <Badge tone="mute">{file.tag}</Badge>}
                {conflictSet.has(file.path) && <Badge tone="bad">{tr("冲突", "Conflict")}</Badge>}
                {outside.has(file.path) && <Badge tone="warn">{tr("超出范围", "Out of scope")}</Badge>}
                <span className="grow" />
                <DiffStat add={file.add} del={file.del} />
              </div>
              {file.hunks.length === 0 && <p className="mute">{file.binary ? tr("二进制文件，没有文本 diff。", "Binary file; no text diff.") : tr("没有文本改动（可能只是改了权限或改了名）。", "No text changes (possibly just a permission change or rename).")}</p>}
              {file.hunks.map((h, i) => {
                const key = `${file.path}#${i}`;
                const text = comments[key] ?? "";
                const r = hunkRange(h);
                const isEditing = editing === key;
                return (
                  <div key={key} className={cx("dr-hunk", text.trim() && "has-comment")}>
                    <div className="dr-hunk-head">
                      <span>
                        {tr(`第 ${i + 1} 段`, `Hunk ${i + 1}`)}
                        {r
                          ? tr(
                              ` · ${r.side === "old" ? "原文件" : ""}第 ${r.from === r.to ? r.from : `${r.from}–${r.to}`} 行`,
                              ` · ${r.side === "old" ? "original " : ""}${r.from === r.to ? `line ${r.from}` : `lines ${r.from}–${r.to}`}`,
                            )
                          : ""}
                      </span>
                      <DiffStat add={h.add} del={h.del} bar={false} />
                      <span className="grow" />
                      {!isEditing && (
                        <button className="btn xs" onClick={() => setEditing(key)}>
                          {text.trim() ? tr("改意见", "Edit comment") : tr("提意见", "Comment")}
                        </button>
                      )}
                    </div>
                    <DiffTable lines={[{ t: "hunk", text: h.header }, ...h.lines]} />
                    {isEditing ? (
                      <div className="dr-comment-edit">
                        <textarea
                          autoFocus
                          rows={3}
                          value={text}
                          placeholder={tr("这一段哪里不对、要怎么改", "What's wrong with this hunk and how should it change")}
                          onChange={(e) => setComments((c) => ({ ...c, [key]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) setEditing(null);
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              setEditing(null);
                            }
                          }}
                        />
                        <div className="dr-comment-acts">
                          <span className="hint grow">{tr("Ctrl+Enter 写好", "Ctrl+Enter to finish")}</span>
                          {text && (
                            <button
                              className="btn xs ghost"
                              onClick={() => {
                                setComments((c) => ({ ...c, [key]: "" }));
                                setEditing(null);
                              }}
                            >
                              {tr("删掉", "Delete")}
                            </button>
                          )}
                          <button className="btn xs primary" onClick={() => setEditing(null)}>
                            {tr("写好了", "Done")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      text.trim() && (
                        <button className="dr-comment" onClick={() => setEditing(key)} title={tr("点一下修改", "Click to edit")}>
                          {text}
                        </button>
                      )
                    )}
                  </div>
                );
              })}
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}

function TreeRow({
  n,
  depth,
  sel,
  onSel,
  byPath,
  conflictSet,
  outside,
  countOf,
}: {
  n: TreeNode;
  depth: number;
  sel: string | null;
  onSel: (p: string) => void;
  byPath: Map<string, DFile>;
  conflictSet: Set<string>;
  outside: Set<string>;
  countOf: (p: string) => number;
}) {
  const [open, setOpen] = useState(true);
  const pad = { paddingLeft: 8 + depth * 14 };
  if (n.file) {
    const f = byPath.get(n.file)!;
    const c = countOf(n.file);
    return (
      <button className={cx("dr-row file", sel === n.file && "on")} style={pad} onClick={() => onSel(n.file!)} title={n.file}>
        <IDoc size={13} />
        <span className="dr-name">{n.name}</span>
        {conflictSet.has(n.file) && <span className="dr-dot bad" title={tr("冲突", "Conflict")} />}
        {outside.has(n.file) && <span className="dr-dot warn" title={tr("超出负责范围", "Outside the member's scope")} />}
        {c > 0 && <span className="dr-count" title={tr(`${c} 条意见`, plural(c, "comment"))}>{c}</span>}
        <span className="grow" />
        <span className="dr-num add">+{f.add}</span>
        <span className="dr-num del">−{f.del}</span>
      </button>
    );
  }
  return (
    <>
      <button className={cx("dr-row dir", open && "open")} style={pad} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <IChevronRight size={12} />
        <span className="dr-name">{n.name}/</span>
      </button>
      {open && n.children.map((c) => <TreeRow key={c.path} n={c} depth={depth + 1} sel={sel} onSel={onSel} byPath={byPath} conflictSet={conflictSet} outside={outside} countOf={countOf} />)}
    </>
  );
}

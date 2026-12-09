import { useMemo, useState } from "react";
import type { ApprovalPayload, ArtifactPayload, GroupEvent } from "../../../../shared/types.js";
import { hub, patchEventLocally } from "../../actions";
import { cx, fmtFull, fmtHM, globMatch } from "../../util";
import { Badge } from "../common";
import { IAlert, IBranch, ICheck, IChevronRight, IDiff, IDoc, IErrorCircle, IMerge, IRefresh, IShield, ISpinner, IX } from "../icons";
import { CopyButton } from "../Markdown";
import { DiffStat, parseStat, type EvCtx } from "./shared";

// ---------- unified diff 解析 ----------
type DLine = { t: "add" | "del" | "ctx" | "hunk" | "note"; text: string; o?: number; n?: number };
interface DFile {
  path: string;
  add: number;
  del: number;
  lines: DLine[];
  tag?: string;
}

function parseDiff(diff: string, fallbackPath: string): DFile[] {
  const files: DFile[] = [];
  let cur: DFile | null = null;
  let o = 0;
  let n = 0;
  const start = (path: string) => {
    cur = { path, add: 0, del: 0, lines: [] };
    files.push(cur);
  };
  for (const raw of diff.replace(/\n$/, "").split("\n")) {
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (git) {
      start(git[2]!);
      continue;
    }
    if (!cur) start(fallbackPath);
    const f = cur!;
    if (/^(index |similarity |dissimilarity |old mode |new mode )/.test(raw)) continue;
    if (raw.startsWith("new file mode")) {
      f.tag = "新文件";
      continue;
    }
    if (raw.startsWith("deleted file mode")) {
      f.tag = "已删除";
      continue;
    }
    if (raw.startsWith("rename from") || raw.startsWith("rename to")) {
      f.tag = "重命名";
      continue;
    }
    if (raw.startsWith("--- ") || raw.startsWith("+++ ")) {
      if (raw.startsWith("+++ ") && !raw.includes("/dev/null") && files.length === 1 && f.path === fallbackPath) {
        f.path = raw.slice(4).replace(/^b\//, "");
      }
      continue;
    }
    if (raw.startsWith("Binary files")) {
      f.tag = "二进制";
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      o = Number(h[1]);
      n = Number(h[2]);
      f.lines.push({ t: "hunk", text: raw });
      continue;
    }
    if (raw.startsWith("+")) {
      f.add++;
      f.lines.push({ t: "add", text: raw.slice(1), n: n++ });
    } else if (raw.startsWith("-")) {
      f.del++;
      f.lines.push({ t: "del", text: raw.slice(1), o: o++ });
    } else if (raw.startsWith("\\") || raw.startsWith("…")) {
      f.lines.push({ t: "note", text: raw.replace(/^\\\s*/, "") });
    } else {
      f.lines.push({ t: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, o: o++, n: n++ });
    }
  }
  return files;
}

function DiffTable({ lines }: { lines: DLine[] }) {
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

const OUT_OF_SCOPE = /^注意：改动超出了.*?负责范围[：:]\s*(.+)$/;

export function ArtifactCard({ ev, ctx }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as ArtifactPayload;
  const [openFiles, setOpenFiles] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<null | "merge" | "recheck">(null);
  const isDiff = p.type === "diff";
  const merged = p.mergedAt !== undefined;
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

  const run = async (kind: "merge" | "recheck") => {
    setBusy(kind);
    try {
      const updated = await hub(kind === "merge" ? "mergeArtifact" : "recheckArtifact", ev.id);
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
    <div className={cx("card diff-card", merged && "merged", superseded && "superseded", conflict && "conflict")} data-ev={ev.id}>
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
          {merged ? (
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
          {superseded && (
            <button
              className="btn sm"
              onClick={() => document.querySelector(`[data-ev="${p.supersededBy}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
            >
              看新卡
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
          <div className="card-title">{p.title}</div>
          <div className="card-sub">
            {(["added", "modified", "deleted"] as const)
              .filter((c) => count(c) > 0)
              .map((c) => `${CHANGE_LABEL[c]} ${count(c)}`)
              .join(" · ")}
            <span>· 已直接写进项目目录</span>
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
            {decided ? (p.decision === "allow" ? "已批准：" : "已拒绝：") : "请求批准："}
            {p.action}
          </div>
          <div className="card-sub">
            {p.source === "cli" ? "CLI 自己的权限请求" : "成员通过 request_approval 申请"}
            {p.decidedAt && <span title={fmtFull(p.decidedAt)}> · {fmtHM(p.decidedAt)} 决定</span>}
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

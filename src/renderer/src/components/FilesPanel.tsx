// 文件区：群里的产物、你上传的附件、项目目录。点文件在应用里预览，右边的小按钮复制路径、在资源管理器里显示、引用到输入框。
import { lazy,Suspense,useCallback, useEffect, useMemo, useState } from "react";
import { changesTitle, type DirEntry, type FilePreview, type GroupFileItem, type GroupSnapshot } from "../../../shared/types.js";
import { hub, PREVIEW_FILE_EVENT } from "../actions";
import { cx, fmtBytes, fmtTime, memberName } from "../util";
import { Modal } from "./common";
import { IChevronDown, IChevronRight, IClip, ICopy, IDiff, IDoc, IFile, IFolder, IImage, IRefresh } from "./icons";
import { copyText, Markdown } from "./Markdown";
import { tr } from "../../../shared/i18n.js";
const Figure=lazy(()=>import("./Figure"));

/** 输入框监听这个事件，把文字插到光标处 */
export const INSERT_EVENT = "aiwg:insert-composer";
export function insertIntoComposer(text: string): void {
  window.dispatchEvent(new CustomEvent(INSERT_EVENT, { detail: text }));
}

type Target = { path: string; title: string };

function useLatestFileEvent(snap: GroupSnapshot): number {
  return useMemo(() => {
    let id = 0;
    for (const e of snap.events) if (e.kind === "artifact" || (e.kind === "message" && (e.payload as { attachments?: unknown[] }).attachments?.length)) id = Math.max(id, e.id);
    return id;
  }, [snap.events]);
}

export function FilesPanel({ snap }: { snap: GroupSnapshot }) {
  const groupId = snap.group.id;
  const [items, setItems] = useState<GroupFileItem[] | null>(null);
  const [preview, setPreview] = useState<Target | null>(null);
  const [open, setOpen] = useState({ artifacts: true, attachments: true, tree: true });
  const [treeKey, setTreeKey] = useState(0);
  const latest = useLatestFileEvent(snap);

  useEffect(() => {
    let alive = true;
    hub("listGroupFiles", groupId)
      .then((list) => alive && setItems(list))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [groupId, latest]);

  const artifacts = (items ?? []).filter((i) => i.source === "artifact");
  const attachments = (items ?? []).filter((i) => i.source === "attachment");
  const show = (path: string, title: string) => setPreview({ path, title });

  return (
    <div className="rail-body files">
      <Section title={tr("产物", "Artifacts")} count={artifacts.length} open={open.artifacts} onToggle={() => setOpen((o) => ({ ...o, artifacts: !o.artifacts }))}>
        {items === null ? (
          <p className="files-empty">{tr("正在读取…", "Loading…")}</p>
        ) : artifacts.length === 0 ? (
          <p className="files-empty">
            {tr(
              "成员还没有分享产物。成员用 share_artifact 发的文件、改动清单和 diff 卡都会列在这里。",
              "No artifacts shared yet. Files members share with share_artifact, change lists and diff cards will show up here.",
            )}
          </p>
        ) : (
          artifacts.map((it) => <ArtifactRow key={it.eventId} it={it} snap={snap} onPreview={show} />)
        )}
      </Section>
      <Section title={tr("附件", "Attachments")} count={attachments.length} open={open.attachments} onToggle={() => setOpen((o) => ({ ...o, attachments: !o.attachments }))}>
        {attachments.length === 0 ? (
          <p className="files-empty">{tr("你随消息上传的文件会列在这里。", "Files you upload with messages will show up here.")}</p>
        ) : (
          attachments.map((it, i) => (
            <FileRow
              key={`${it.eventId}-${i}`}
              icon={/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(it.title) ? <IImage size={14} /> : <IClip size={14} />}
              name={it.title}
              meta={`${it.size !== undefined ? fmtBytes(it.size) + " · " : ""}${fmtTime(it.createdAt)} · #${it.eventId}`}
              path={it.path}
              groupId={groupId}
              onOpen={() => show(it.path, it.title)}
            />
          ))
        )}
      </Section>
      <Section
        title={tr("项目文件", "Project files")}
        open={open.tree}
        onToggle={() => setOpen((o) => ({ ...o, tree: !o.tree }))}
        action={
          <button className="icon-btn xs" title={tr("刷新", "Refresh")} aria-label={tr("刷新项目文件", "Refresh project files")} onClick={() => setTreeKey((k) => k + 1)}>
            <IRefresh size={12} />
          </button>
        }
      >
        <p className="files-root mono" title={snap.group.rootDir}>
          {snap.group.rootDir}
        </p>
        <Tree key={`${treeKey}-${latest}`} groupId={groupId} rel="" depth={0} onPreview={show} />
      </Section>
      {preview && <PreviewModal groupId={groupId} target={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

function Section({
  title,
  count,
  open,
  onToggle,
  action,
  children,
}: {
  title: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="files-sec">
      <div className="files-sec-head">
        <button className="files-sec-toggle" onClick={onToggle} aria-expanded={open}>
          {open ? <IChevronDown size={12} /> : <IChevronRight size={12} />}
          {title}
          {count !== undefined && <span className="count">{count}</span>}
        </button>
        {action}
      </div>
      {open && <div className="files-sec-body">{children}</div>}
    </section>
  );
}

function ArtifactRow({ it, snap, onPreview }: { it: GroupFileItem; snap: GroupSnapshot; onPreview: (path: string, title: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const who = memberName(snap.members, it.memberId);
  const meta = `${who} · ${fmtTime(it.createdAt)} · #${it.eventId}`;
  const groupId = snap.group.id;
  if (it.type === "changes") {
    const files = it.files ?? [];
    return (
      <div className="files-group">
        <button className="files-row" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
          <span className="files-ico">{expanded ? <IChevronDown size={14} /> : <IChevronRight size={14} />}</span>
          <span className="files-main">
            <span className="files-name">{changesTitle({ files })}</span>
            <span className="files-meta" title={tr("按这一轮前后的快照比对，不一定都是这位成员写的", "Compared against snapshots before and after this turn; not every change was necessarily made by this member")}>
              {meta}
            </span>
          </span>
        </button>
        {expanded &&
          files.map((f) => (
            <FileRow
              key={f.path}
              nested
              icon={<span className={cx("chg", `chg-${f.change}`)}>{f.change === "added" ? tr("新", "A") : f.change === "deleted" ? tr("删", "D") : tr("改", "M")}</span>}
              name={f.path}
              path={f.path}
              groupId={groupId}
              disabled={f.change === "deleted"}
              onOpen={() => onPreview(f.path, f.path)}
            />
          ))}
      </div>
    );
  }
  if (it.type === "diff") {
    return (
      <div className="files-row static" title={tr("diff 卡在聊天里查看、合并", "View and merge diff cards in the chat")}>
        <span className="files-ico">
          <IDiff size={14} />
        </span>
        <span className="files-main">
          <span className="files-name">{it.title}</span>
          <span className="files-meta">
            {it.branch ? `${it.branch} · ` : ""}
            {it.stat ? `${it.stat.split("\n").pop()?.trim()} · ` : ""}
            {meta}
          </span>
        </span>
      </div>
    );
  }
  return (
    <FileRow
      icon={it.type === "image" ? <IImage size={14} /> : <IDoc size={14} />}
      name={it.title}
      meta={`${baseName(it.path)} · ${meta}`}
      path={it.path}
      groupId={groupId}
      onOpen={() => onPreview(it.path, it.title)}
    />
  );
}

function FileRow({
  icon,
  name,
  meta,
  path,
  groupId,
  onOpen,
  nested,
  disabled,
  dimmed,
  indent = 0,
}: {
  icon: React.ReactNode;
  name: string;
  meta?: string;
  path: string;
  groupId: string;
  onOpen: () => void;
  nested?: boolean;
  disabled?: boolean;
  dimmed?: boolean;
  indent?: number;
}) {
  return (
    <div className={cx("files-row", nested && "nested", dimmed && "dimmed")} style={indent ? { paddingLeft: 6 + indent * 14 } : undefined}>
      <button className="files-hit" onClick={onOpen} disabled={disabled} title={disabled ? tr("文件已删除", "File deleted") : tr(`预览 ${path}`, `Preview ${path}`)}>
        <span className="files-ico">{icon}</span>
        <span className="files-main">
          <span className="files-name">{name}</span>
          {meta && <span className="files-meta">{meta}</span>}
        </span>
      </button>
      <RowActions groupId={groupId} path={path} disabled={disabled} />
    </div>
  );
}

function RowActions({ groupId, path, disabled }: { groupId: string; path: string; disabled?: boolean }) {
  return (
    <span className="files-acts">
      <button className="icon-btn xs" title={tr("复制路径", "Copy path")} aria-label={tr("复制路径", "Copy path")} onClick={() => void copyText(path)}>
        <ICopy size={12} />
      </button>
      <button className="icon-btn xs" title={tr("在资源管理器中显示", "Show in File Explorer")} aria-label={tr("在资源管理器中显示", "Show in File Explorer")} disabled={disabled} onClick={() => void hub("openGroupFile", groupId, path, true).catch(() => undefined)}>
        <IFolder size={12} />
      </button>
      <button className="icon-btn xs at" title={tr("引用到输入框", "Insert into message box")} aria-label={tr("引用到输入框", "Insert into message box")} onClick={() => insertIntoComposer(`\`${path}\` `)}>
        @
      </button>
    </span>
  );
}

/** 项目目录：只在展开时列下一层 */
function Tree({ groupId, rel, depth, onPreview }: { groupId: string; rel: string; depth: number; onPreview: (path: string, title: string) => void }) {
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({});
  const load = useCallback(() => {
    hub("listProjectDir", groupId, rel)
      .then(setEntries)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [groupId, rel]);
  useEffect(load, [load]);
  if (error) return <p className="files-empty">{error}</p>;
  if (!entries) return <p className="files-empty" style={{ paddingLeft: 6 + depth * 14 }}>{tr("正在读取…", "Loading…")}</p>;
  if (entries.length === 0 && depth === 0) return <p className="files-empty">{tr("目录是空的。", "This folder is empty.")}</p>;
  return (
    <>
      {entries.map((e) =>
        e.dir ? (
          <div key={e.path}>
            <div className={cx("files-row", e.dimmed && "dimmed")} style={{ paddingLeft: 6 + depth * 14 }}>
              <button className="files-hit" onClick={() => setOpenDirs((o) => ({ ...o, [e.path]: !o[e.path] }))} aria-expanded={!!openDirs[e.path]}>
                <span className="files-ico">{openDirs[e.path] ? <IChevronDown size={14} /> : <IChevronRight size={14} />}</span>
                <span className="files-main">
                  <span className="files-name">
                    <IFolder size={13} /> {e.name}
                  </span>
                </span>
              </button>
              <RowActions groupId={groupId} path={e.path} />
            </div>
            {openDirs[e.path] && <Tree groupId={groupId} rel={e.path} depth={depth + 1} onPreview={onPreview} />}
          </div>
        ) : (
          <FileRow
            key={e.path}
            icon={/\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(e.name) ? <IImage size={14} /> : <IFile size={14} />}
            name={e.name}
            meta={fmtBytes(e.size)}
            path={e.path}
            groupId={groupId}
            dimmed={e.dimmed}
            indent={depth}
            onOpen={() => onPreview(e.path, e.name)}
          />
        ),
      )}
    </>
  );
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

/** 聊天里点的文件在这里预览：应用里看不了的（二进制、太大的图、文件夹）直接交给系统打开 */
export function FilePreviewHost({ groupId }: { groupId: string }) {
  const [target, setTarget] = useState<Target | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ groupId: string; path: string; title: string }>).detail;
      if (d.groupId === groupId) setTarget({ path: d.path, title: d.title });
    };
    window.addEventListener(PREVIEW_FILE_EVENT, on);
    return () => window.removeEventListener(PREVIEW_FILE_EVENT, on);
  }, [groupId]);
  useEffect(() => setTarget(null), [groupId]);
  return target ? <PreviewModal key={target.path} groupId={groupId} target={target} onClose={() => setTarget(null)} external /> : null;
}

function PreviewModal({ groupId, target, onClose, external }: { groupId: string; target: Target; onClose: () => void; external?: boolean }) {
  const [data, setData] = useState<FilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const isMd = /\.(md|markdown)$/i.test(target.path);
  const [pixels,setPixels]=useState(0);
  const [paper,setPaper]=useState(/\.svg$/i.test(target.path));
  const canPlot=data&&((data.kind==="image"&&/\.svg$/i.test(data.path))||(data.kind==="text"&&(/\.[ct]sv$/i.test(data.path)||(/\.html?$/i.test(data.path)&&/<svg\b/i.test(data.text??"")))));
  const [source, setSource] = useState(!isMd);
  useEffect(() => {
    let alive = true;
    setError(null);
    hub("previewGroupFile", groupId, target.path)
      .then((p) => alive && setData(p))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [groupId, target.path, rev]);
  // 从聊天里点开的：应用里看不了就直接用默认程序打开，不留一个空框
  useEffect(() => {
    if (!external || !data || data.kind === "text" || data.kind === "image") return;
    void hub("openGroupFile", groupId, data.path, false).catch(() => undefined);
    onClose();
  }, [external, data, groupId, onClose]);
  const path = data?.path ?? target.path;
  return (
    <Modal
      wide
      className="file-preview"
      title={target.title}
      subtitle={
        <span className="mono">
          {path}
          {data && data.kind !== "dir" ? ` · ${fmtBytes(data.size)}` : ""}
          {data?.mtime ? ` · ${fmtTime(data.mtime)}` : ""}
        </span>
      }
      onClose={onClose}
      noAutoFocus
      footer={
        <>
          {canPlot&&<button className="btn sm" data-paper onClick={()=>setPaper(!paper)}>{paper?tr("看原件","Original"):tr("论文图","Figure")}</button>}
          {isMd && data?.kind === "text" && (
            <button className="btn sm ghost" onClick={() => setSource((s) => !s)}>
              {source ? tr("看排版", "View rendered") : tr("看源码", "View source")}
            </button>
          )}
          <button className="btn sm ghost" onClick={() => setRev((r) => r + 1)}>
            <IRefresh size={14} /> {tr("刷新", "Refresh")}
          </button>
          <span className="fp-spacer" />
          <button className="btn sm" onClick={() => void copyText(path)}>
            <ICopy size={14} /> {tr("复制路径", "Copy path")}
          </button>
          <button
            className="btn sm"
            onClick={() => {
              insertIntoComposer(`\`${path}\` `);
              onClose();
            }}
          >
            {tr("引用到输入框", "Insert into message box")}
          </button>
          <button className="btn sm" onClick={() => void hub("openGroupFile", groupId, path, true).catch(() => undefined)}>
            <IFolder size={14} /> {tr("在资源管理器中显示", "Show in File Explorer")}
          </button>
          <button className="btn sm primary" onClick={() => void hub("openGroupFile", groupId, path, false).catch(() => undefined)}>
            {tr("用默认程序打开", "Open with default app")}
          </button>
        </>
      }
    >
      {error ? (
        <div className="inline-alert">{error}</div>
      ) : !data ? (
        <p className="mute">{tr("正在读取…", "Loading…")}</p>
      ) : canPlot&&paper ? (
        <Suspense fallback={<span>…</span>}><Figure key={data.path+rev} file={data} group={groupId}/></Suspense>
      ) : data.kind === "image" ? (
        <>
        <div className="fp-image">
          <img src={data.dataUrl} alt={target.title} onLoad={e=>setPixels(e.currentTarget.naturalWidth)}/>
        </div>
        {pixels>0&&/\.(png|jpe?g|webp)$/i.test(path)&&<small>{tr("原图宽","Original width")} {pixels} px · {tr("有效分辨率","Effective resolution")} {([89,183]).map(mm=>mm+" mm ≈ "+Math.round(pixels*25.4/mm)+" dpi").join(" · ")}</small>}
        </>
      ) : data.kind === "text" ? (
        <>
          {data.truncated && <div className="inline-alert">{tr("文件太大，只显示开头 512 KB。完整内容请用默认程序打开。", "File is too large; showing the first 512 KB only. Open it with the default app to see everything.")}</div>}
          {isMd && !source ? <Markdown text={data.text ?? ""} className="fp-md" /> : <CodeView text={data.text ?? ""} />}
        </>
      ) : data.kind === "dir" ? (
        <p className="mute">{tr("这是一个文件夹，点「在资源管理器中显示」打开它。", "This is a folder. Click \"Show in File Explorer\" to open it.")}</p>
      ) : (
        <p className="mute">
          {data.kind === "too_big"
            ? tr("图片太大，不在应用里预览。", "The image is too large to preview in the app. ")
            : tr("这是二进制文件，应用里没法预览。", "This is a binary file and can't be previewed in the app. ")}
          {tr("点「用默认程序打开」查看。", "Click \"Open with default app\" to view it.")}
        </p>
      )}
    </Modal>
  );
}

function CodeView({ text }: { text: string }) {
  const lines = text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return (
    <div className="fp-code mono" role="region" aria-label={tr("文件内容", "File contents")}>
      {lines.map((l, i) => (
        <div key={i} className="fp-line">
          <span className="fp-ln">{i + 1}</span>
          <span className="fp-tx">{l || " "}</span>
        </div>
      ))}
    </div>
  );
}

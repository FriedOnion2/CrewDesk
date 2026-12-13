import { tr } from "../../../shared/i18n.js";
// 附件：消息里已发出的附件条，和输入框里待发送的附件。
import type { Attachment } from "../../../shared/types.js";
import { hub, previewInApp } from "../actions";
import { fmtBytes, isImageName } from "../util";
import { IFile, IFolder, IImage, IX } from "./icons";

/** 已发出的附件：点名字先在应用里预览（Ctrl+点击用系统程序打开），右边的按钮在文件夹里显示 */
export function AttachmentList({ items, groupId }: { items: Attachment[]; groupId?: string }) {
  if (!items.length) return null;
  return (
    <div className="att-list">
      {items.map((a) => (
        <div key={a.path} className="att-chip" title={`${a.path}${groupId ? tr("\n点击在应用里预览 · Ctrl+点击用默认程序打开", "\nClick to preview in the app · Ctrl+click to open with the default program") : ""}`}>
          <button
            className="att-open"
            onClick={(e) => {
              if (groupId && !e.ctrlKey && !e.metaKey) previewInApp(groupId, a.path, a.name);
              else void hub("openAttachment", a.path, false).catch(() => undefined);
            }}
          >
            <span className="att-ico">{isImageName(a.name, a.mime) ? <IImage size={14} /> : <IFile size={14} />}</span>
            <span className="att-name">{a.name}</span>
            <span className="att-size">{fmtBytes(a.size)}</span>
          </button>
          <button
            className="att-side"
            onClick={() => void hub("openAttachment", a.path, true).catch(() => undefined)}
            title={tr("在文件夹中显示", "Show in folder")}
            aria-label={tr(`在文件夹中显示 ${a.name}`, `Show ${a.name} in folder`)}
          >
            <IFolder size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

export interface PendingFile {
  id: number;
  file: File;
  /** 图片的预览地址（blob:），不是图片为 undefined */
  preview?: string;
}

/** 输入框里待发送的附件：图片显示缩略图，可以逐个移除 */
export function PendingFiles({ files, onRemove }: { files: PendingFile[]; onRemove: (id: number) => void }) {
  if (!files.length) return null;
  return (
    <div className="att-pending" aria-label={tr("待发送的附件", "Attachments to send")}>
      {files.map((f) => (
        <div key={f.id} className="att-pend" title={f.file.name}>
          {f.preview ? (
            <img className="att-thumb" src={f.preview} alt="" />
          ) : (
            <span className="att-thumb att-thumb-file">
              <IFile size={16} />
            </span>
          )}
          <span className="att-pend-text">
            <span className="att-name">{f.file.name}</span>
            <span className="att-size">{fmtBytes(f.file.size)}</span>
          </span>
          <button className="att-remove" onClick={() => onRemove(f.id)} title={tr("移除", "Remove")} aria-label={tr(`移除 ${f.file.name}`, `Remove ${f.file.name}`)}>
            <IX size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

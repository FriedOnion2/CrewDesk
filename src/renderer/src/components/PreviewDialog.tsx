// 打开本机网页预览、一键截图放进待发附件：让「UI 验收」这类成员看到项目跑起来的真实页面
import { useState } from "react";
import type { AttachmentUpload, GroupSnapshot } from "../../../shared/types.js";
import { tr } from "../../../shared/i18n.js";
import { hub } from "../actions";
import { Modal } from "./common";
import { IGlobe, ISpinner } from "./icons";

const LAST_KEY = "aiwg-preview-url";

/** 地址栏候选：上次用的 + 每个写代码成员的端口段起点 + 常见 dev server 端口 */
function suggestions(snap: GroupSnapshot): { url: string; note: string }[] {
  const out: { url: string; note: string }[] = [];
  const seen = new Set<string>();
  const add = (url: string, note: string) => {
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ url, note });
  };
  const last = localStorage.getItem(LAST_KEY);
  if (last) add(last, tr("上次用的", "Last used"));
  for (const r of snap.runtimes) {
    const m = snap.members.find((x) => x.id === r.memberId && !x.removed);
    if (m && r.portBase !== undefined) add(`http://localhost:${r.portBase}`, tr(`${m.name} 的端口`, `${m.name}'s port`));
  }
  add("http://localhost:5173", tr("Vite 默认", "Vite default"));
  add("http://localhost:3000", tr("Next / CRA 默认", "Next / CRA default"));
  return out;
}

export function PreviewDialog({ snap, onClose, onShot }: { snap: GroupSnapshot; onClose: () => void; onShot: (up: AttachmentUpload) => void }) {
  const list = suggestions(snap);
  const [url, setUrl] = useState(list[0]?.url ?? "http://localhost:5173");
  const [busy, setBusy] = useState<null | "open" | "shot">(null);
  const problem = /^https?:\/\/\S+$/i.test(url.trim()) ? null : tr("地址要以 http:// 或 https:// 开头", "The address must start with http:// or https://");

  const go = async (kind: "open" | "shot") => {
    if (problem) return;
    const u = url.trim();
    localStorage.setItem(LAST_KEY, u);
    setBusy(kind);
    try {
      if (kind === "open") await hub("openPreview", u);
      else {
        onShot(await hub("capturePage", u));
        onClose();
      }
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      title={tr("网页预览与截图", "Web preview & screenshot")}
      subtitle={tr(
        "打开项目跑起来的页面（先让成员或你自己把 dev server 起好）。截图会放进待发附件，看过再发。预览窗口开着同一个页面时，截的就是你在里面点出来的样子。",
        "Open the running project's page (start the dev server first, yourself or via a member). Screenshots go into your pending attachments so you can check before sending. If the preview window has the same page open, the screenshot captures whatever state you've clicked it into.",
      )}
      onClose={onClose}
      footer={
        <>
          {problem && <span className="foot-err">{problem}</span>}
          <span className="grow" />
          <button className="btn" disabled={busy !== null || problem !== null} onClick={() => void go("open")}>
            {busy === "open" ? <ISpinner size={14} /> : <IGlobe size={14} />}
            {tr("打开预览窗口", "Open preview window")}
          </button>
          <button className="btn primary" disabled={busy !== null || problem !== null} onClick={() => void go("shot")}>
            {busy === "shot" ? tr("截图中…", "Capturing…") : tr("截图附上", "Attach screenshot")}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="label">{tr("地址", "Address")}</span>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          spellCheck={false}
          placeholder="http://localhost:5173"
          onKeyDown={(e) => {
            if (e.key === "Enter") void go("shot");
          }}
        />
      </label>
      <div className="preview-suggest">
        {list.map((s) => (
          <button key={s.url} className="chip" onClick={() => setUrl(s.url)} title={s.note}>
            <span className="mono">{s.url.replace(/^https?:\/\//, "")}</span>
            <em>{s.note}</em>
          </button>
        ))}
      </div>
      <em className="hint">{tr("成员也能自己截：它们有 capture_page 工具，只认本机地址（localhost / 127.0.0.1）。", "Members can take screenshots too: they have a capture_page tool that only accepts local addresses (localhost / 127.0.0.1).")}</em>
    </Modal>
  );
}

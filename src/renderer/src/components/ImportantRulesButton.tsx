import { useEffect, useRef, useState } from "react";
import { tr } from "../../../shared/i18n.js";
import { RULES_MAX_CHARS, type ImportantRules } from "../../../shared/types.js";
import { estimateTokens } from "../../../shared/estimateTokens.js";
import { confirmDialog, fire, hub, toast } from "../actions";
import { Modal } from "./common";
import { ILock } from "./icons";

export function ImportantRulesButton({ groupId, name }: { groupId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="btn sm" title={tr("重要规则", "Important rules")} aria-label={tr("重要规则", "Important rules")} onClick={() => setOpen(true)}>
      <ILock size={14}/><span className="btn-label">{tr("重要规则", "Rules")}</span>
    </button>
    {open && <RulesEditor groupId={groupId} name={name} close={() => setOpen(false)} />}
  </>;
}

function RulesEditor({ groupId, name, close }: { groupId: string; name: string; close: () => void }) {
  const [saved, setSaved] = useState<ImportantRules>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    hub("getImportantRules", groupId).then(doc => {
      if (live) { setSaved(doc); setDraft(doc.text); }
    }).catch(() => {});
    return () => { live = false; };
  }, [groupId]);
  const dirty = !!saved && (draft.trim() ? draft : "") !== saved.text;
  const clearing = !!saved?.text && !draft.trim();
  const leave = async () => {
    if (!busy && (!dirty || await confirmDialog({ title: tr("放弃草稿？", "Discard draft?"), message: tr("已生效的规则不会改变。", "The active rules will remain unchanged."), danger: true }))) close();
  };
  const save = async () => {
    if (!saved || busy) return;
    setBusy(true);
    try {
      const next = await hub("saveImportantRules", groupId, saved.revision, draft);
      if (next) {
        setSaved(next);
        setDraft(next.text);
        toast(tr("已确认，下次唤醒或插话生效", "Confirmed. Applies on the next wake or steering message."), "info");
      }
    } catch { /* hub reports the error */ } finally { setBusy(false); }
  };
  const read = async (file: File) => {
    setBusy(true);
    try {
      if (!/\.md$/i.test(file.name) || file.size > RULES_MAX_CHARS * 4) throw Error();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (text.includes("\0") || text.length > RULES_MAX_CHARS) throw Error();
      setDraft(text);
    } catch { toast(tr("请导入 32,000 字符以内的 UTF-8 .md 文件", "Choose a UTF-8 .md file up to 32,000 characters.")); }
    finally { setBusy(false); }
  };
  return <Modal wide noAutoFocus className="team-panel rules-panel" title={tr("重要规则 · RULES.md", "Important rules · RULES.md")} subtitle={name} onClose={() => void leave()}
    footer={<>
      <button className="btn" disabled={busy} onClick={() => void leave()}>{tr("关闭", "Close")}</button>
      <button className={clearing ? "btn danger" : "btn primary"} disabled={!dirty || busy || draft.length > RULES_MAX_CHARS} onClick={() => void save()}>
        {clearing ? tr("确认清空…", "Confirm removal…") : saved?.text ? tr("确认修改…", "Review changes…") : tr("确认启用…", "Enable rules…")}
      </button>
    </>}>
    <p className="hint">{tr("全群每次唤醒都先读这份文件，优先于 SPEC、P0 和其他项目文件。只有你在桌面弹窗中确认后才能修改。导入的是草稿，外部文件的变化不会自动同步。", "Sent first on every wake, ahead of SPEC, P0 and other project files. Only your desktop confirmation can apply changes. Imported files are drafts, never live links.")}</p>
    <div className="team-row">
      <span className="hint">{saved ? (saved.text ? tr("生效中", "Active") : tr("未启用", "Inactive")) + " · v" + saved.revision : "…"}{dirty && tr(" · 草稿未生效", " · Unsaved draft")}</span>
      <input ref={picker} type="file" hidden accept=".md" onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void read(f); }}/>
      <button className="btn sm" disabled={!saved || busy} onClick={() => picker.current?.click()}>{tr("导入 MD", "Import MD")}</button>
      <button className="btn sm" disabled={!saved?.text || busy} onClick={() => fire("exportImportantRules", groupId)}>{tr("导出生效版", "Export active")}</button>
    </div>
    <textarea aria-label="RULES.md" value={draft} rows={13} disabled={!saved || busy} onChange={e => setDraft(e.target.value)}
      placeholder={tr("# 重要规则\n\n写入必须遵守的约定、操作顺序或验收流程。", "# Important rules\n\nAdd essential agreements, procedures or acceptance criteria.")}/>
    <div className="team-row">
      <span className="hint">{draft.length.toLocaleString()} / 32,000 · ≈ {estimateTokens(draft).toLocaleString()} tokens</span>
      {saved?.previous !== undefined && <button className="link-btn" disabled={busy} onClick={() => setDraft(saved.previous!)}>{tr("载入上一版", "Load previous")}</button>}
      {dirty && <button className="link-btn" disabled={busy} onClick={() => setDraft(saved!.text)}>{tr("撤销编辑", "Undo edits")}</button>}
      <button className="link-btn danger-text" disabled={busy || !draft} onClick={() => setDraft("")}>{tr("清空草稿", "Clear draft")}</button>
    </div>
    {dirty && saved?.text && <details><summary>{tr("对照当前生效版", "Compare with active version")}</summary><pre>{saved.text}</pre></details>}
  </Modal>;
}

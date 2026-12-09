import { useState } from "react";
import type { GroupSnapshot, Member, MemberDraft, HubApi } from "../../../shared/types.js";
import { hub, updateMemberWithConfirm } from "../actions";
import { dispatch, useApp } from "../store";
import { Modal } from "./common";
import { providerUsable } from "../util";
import { DraftFields, draftProblem, newDraft } from "./DraftFields";

function memberToDraft(m: Member): MemberDraft {
  return {
    providerId: m.providerId,
    name: m.name,
    model: m.model,
    effort: m.effort,
    roleIds: [...m.roleIds],
    roleExtra: m.roleExtra,
    permissionTier: m.permissionTier,
    inheritPersonalSetup: m.inheritPersonalSetup,
    scopeGlobs: m.scopeGlobs,
  };
}

type Patch = Parameters<HubApi["updateMember"]>[1];

function diffPatch(m: Member, d: MemberDraft): Patch {
  const p: Patch = {};
  if (d.name.trim() !== m.name) p.name = d.name.trim();
  if (d.model !== m.model) p.model = d.model;
  if (d.effort !== m.effort) p.effort = d.effort;
  if (d.roleIds.length !== m.roleIds.length || d.roleIds.some((id) => !m.roleIds.includes(id))) p.roleIds = d.roleIds;
  if (d.roleExtra !== m.roleExtra) p.roleExtra = d.roleExtra;
  if (d.permissionTier !== m.permissionTier) p.permissionTier = d.permissionTier;
  if ((d.inheritPersonalSetup ?? true) !== m.inheritPersonalSetup) p.inheritPersonalSetup = d.inheritPersonalSetup ?? true;
  const globs = d.scopeGlobs ?? [];
  if (globs.join("\n") !== m.scopeGlobs.join("\n")) p.scopeGlobs = globs;
  return p;
}

/** member 为 null 时是「拉人」，否则是编辑 */
export function MemberEditor({ snap, member, onClose }: { snap: GroupSnapshot; member: Member | null; onClose: () => void }) {
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const taken = snap.members.filter((m) => !m.removed && m.id !== member?.id).map((m) => m.name);
  const [draft, setDraft] = useState<MemberDraft | null>(() => {
    if (member) return memberToDraft(member);
    const p = providers.find(providerUsable);
    return p ? newDraft(p, roles, taken) : null;
  });
  const [applyNow, setApplyNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const problem = draft ? draftProblem(draft, taken) : "还没有可用的接入方式";

  const submit = async () => {
    if (!draft || problem) return;
    setBusy(true);
    try {
      if (!member) {
        const m = await hub("addMember", snap.group.id, { ...draft, name: draft.name.trim() });
        dispatch({ type: "hub", u: { type: "member", member: m } });
        onClose();
        return;
      }
      const patch = diffPatch(member, draft);
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      const r = await updateMemberWithConfirm(member, patch, { applyNow });
      if (r) onClose();
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      wide
      title={member ? `编辑成员 · ${member.name}` : "拉人进群"}
      onClose={onClose}
      footer={
        <>
          {problem && <span className="foot-err">{problem}</span>}
          {member && (
            <label className="check foot-check" title="勾选后正在跑的这一轮会被打断，新配置马上生效；否则下一轮生效">
              <input type="checkbox" checked={applyNow} onChange={(e) => setApplyNow(e.target.checked)} /> 立即生效
            </label>
          )}
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={busy || problem !== null} onClick={() => void submit()}>
            {member ? "保存" : "拉进群"}
          </button>
        </>
      }
    >
      {draft ? (
        <DraftFields draft={draft} onChange={setDraft} takenNames={taken} showScope showCardPicker={!member} lockProvider={!!member} />
      ) : (
        <p className="mute">还没有接入任何 CLI，先到「模型与接入」里刷新一下。</p>
      )}
    </Modal>
  );
}

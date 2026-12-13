import type { Card } from "../../../../shared/types.js";
import { PERMISSION_LABEL } from "../../../../shared/types.js";
import { confirmDialog, fire } from "../../actions";
import { useApp } from "../../store";
import { initials, providerColor, providerLabel, roleName } from "../../util";
import { Avatar, Badge, Modal, VendorTag } from "../common";
import { tr } from "../../../../shared/i18n.js";

export function CardsPage({ onClose }: { onClose: () => void }) {
  const cards = useApp((s) => s.cards);
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const remove = async (c: Card) => {
    const ok = await confirmDialog({
      title: tr(`删除名片「${c.name}」？`, `Delete member card "${c.name}"?`),
      message: tr("只删除这份配置，不影响已经拉进群的成员。", "Only this saved profile is deleted; members already in groups are not affected."),
      okText: tr("删除", "Delete"),
      danger: true,
    });
    if (ok) fire("deleteCard", c.id);
  };
  return (
    <Modal wide noAutoFocus title={tr("名片夹", "Member cards")} onClose={onClose}>
      <p className="page-lede">
        {tr(
          "名片只存配置（名字、模型、强度、角色和权限），拉进群时生成新实例，不带聊天记录和会话。在成员面板点「存为名片」即可收藏。",
          "A member card stores only the setup (name, model, effort, roles and permission). Adding it to a group creates a new member, without chat history or sessions. Click \"Save as card\" in the member panel to save one.",
        )}
      </p>
      {cards.length === 0 && <div className="page-empty">
          {tr(
            "名片夹是空的。在成员卡的「…」菜单里点「存为名片」，就能把一套配置收藏起来。",
            "No member cards yet. Click \"Save as card\" in a member's \"…\" menu to save its setup.",
          )}
        </div>}
      <div className="card-grid">
        {cards.map((c) => (
          <div key={c.id} className="bcard">
            <div className="top">
              <Avatar text={initials(c.name)} color={providerColor(c.providerId, 0)} size={32} providerId={c.providerId} />
              <div className="bcard-id">
                <b>{c.name}</b>
                <VendorTag providerId={c.providerId} label={providerLabel(providers, c.providerId)} full />
              </div>
              <span className="grow" />
              <button className="btn xs danger-ghost" onClick={() => void remove(c)}>
                {tr("删除", "Delete")}
              </button>
            </div>
            <div className="kv">
              <span>{tr("模型", "Model")}</span>
              <b>
                {c.model} · {c.effort}
              </b>
              <span>{tr("角色", "Role")}</span>
              <b>{roleName(roles, c.roleIds, c.roleExtra)}</b>
              <span>{tr("权限", "Permission")}</span>
              <b>{PERMISSION_LABEL[c.permissionTier]}</b>
            </div>
            {c.roleIds.length > 0 && c.roleExtra && <div className="s small">{tr(`补充：${c.roleExtra}`, `Notes: ${c.roleExtra}`)}</div>}
            {c.inheritPersonalSetup === false && <Badge tone="mute">{tr("精简模式", "Minimal mode")}</Badge>}
          </div>
        ))}
      </div>
    </Modal>
  );
}

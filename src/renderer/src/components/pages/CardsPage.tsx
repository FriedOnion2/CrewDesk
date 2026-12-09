import type { Card } from "../../../../shared/types.js";
import { PERMISSION_LABEL } from "../../../../shared/types.js";
import { confirmDialog, fire } from "../../actions";
import { useApp } from "../../store";
import { initials, providerColor, providerLabel, roleName } from "../../util";
import { Avatar, Badge, Modal, VendorTag } from "../common";

export function CardsPage({ onClose }: { onClose: () => void }) {
  const cards = useApp((s) => s.cards);
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const remove = async (c: Card) => {
    const ok = await confirmDialog({ title: `删除名片「${c.name}」？`, message: "只删除这份配置，不影响已经拉进群的成员。", okText: "删除", danger: true });
    if (ok) fire("deleteCard", c.id);
  };
  return (
    <Modal wide noAutoFocus title="名片夹" onClose={onClose}>
      <p className="page-lede">名片只存配置（名字、模型、强度、角色和权限），拉进群时生成新实例，不带聊天记录和会话。在成员面板点「存为名片」即可收藏。</p>
      {cards.length === 0 && <div className="page-empty">名片夹是空的。在成员卡的「…」菜单里点「存为名片」，就能把一套配置收藏起来。</div>}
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
                删除
              </button>
            </div>
            <div className="kv">
              <span>模型</span>
              <b>
                {c.model} · {c.effort}
              </b>
              <span>角色</span>
              <b>{roleName(roles, c.roleIds, c.roleExtra)}</b>
              <span>权限</span>
              <b>{PERMISSION_LABEL[c.permissionTier]}</b>
            </div>
            {c.roleIds.length > 0 && c.roleExtra && <div className="s small">补充：{c.roleExtra}</div>}
            {c.inheritPersonalSetup === false && <Badge tone="mute">精简模式</Badge>}
          </div>
        ))}
      </div>
    </Modal>
  );
}

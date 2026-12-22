import { isApiProviderId } from "../../../shared/api-providers.js";
import { tr } from "../../../shared/i18n.js";
import { DEFAULT_AUTO_FRESH_TOKENS, type Group, type Member } from "../../../shared/types.js";
import { fire } from "../actions";
import { fmtTokens } from "../util";

export function reportsContext(member: Member) {
  return ["claude", "codex"].includes(member.providerId) || isApiProviderId(member.providerId);
}

export function ContextLimit({ member, group }: { member: Member; group: Group }) {
  const inherited = group.autoFreshTokens ?? DEFAULT_AUTO_FRESH_TOKENS;
  const label = (n: number) => n ? fmtTokens(n) : tr("不限 token", "No token cap");
  const limits = new Set([50_000, 75_000, 100_000, 125_000, 150_000, 200_000, 250_000, 300_000, 400_000, 500_000, 750_000, 1_000_000]);
  if (member.contextLimit) limits.add(member.contextLimit);
  return (
    <select
      className="ctx-limit"
      aria-label={tr(member.name + " 的上下文上限", member.name + " context limit")}
      title={tr("按轮检查，达到上限后写交接摘要并换新会话。群里的百分比阈值仍生效。", "Checked between turns. At the limit, summarize and switch sessions. The group percentage still applies.")}
      value={member.contextLimit ?? ""}
      onChange={(e) => fire("updateMember", member.id, { contextLimit: e.target.value === "" ? undefined : Number(e.target.value) })}
    >
      <option value="">{tr("跟随群设置", "Group default")} · {label(inherited)}</option>
      {[...limits].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{label(v)} tokens</option>)}
      <option value={0}>{label(0)}</option>
    </select>
  );
}

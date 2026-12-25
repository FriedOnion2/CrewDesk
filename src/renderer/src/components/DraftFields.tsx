// 成员配置表单：建群向导、拉人、编辑成员共用。
import { useState } from "react";
import type { Card, Effort, MemberDraft, ModelInfo, PermissionTier, ProviderView, Role } from "../../../shared/types.js";
import { PERMISSION_LABEL, PERMISSION_ORDER } from "../../../shared/types.js";
import { hub } from "../actions";
import { dispatch, useApp } from "../store";
import { tr } from "../../../shared/i18n.js";
import { ALL_EFFORTS, cx, providerOptionLabel, roleLabel, splitGlobs, providerUsable, suggestedTierFor, setupDisclosure } from "../util";
import { Badge } from "./common";
import { IRefresh, ISpinner } from "./icons";

/** 默认名字里的公司名：三家 CLI 用厂商，导入的 API 用你起的名字 */
const COMPANY: Record<string, string> = { claude: "Anthropic", codex: "OpenAI", agy: "Google" };
/** 模型 id 开头的产品线名字（公司名已经说明了，后缀里不再重复） */
const BRAND = /^(claude|gpt|chatgpt|gemini|deepseek|qwen\d*|glm|kimi|moonshot|doubao|ernie|hunyuan|llama\d*|mistral|grok|baichuan|minimax|abab\d*|yi)$/;

function companyOf(provider: ProviderView | undefined, providerId: string): string {
  const raw = provider?.api?.vendor || COMPANY[providerId] || provider?.label || providerId;
  return raw.replace(/[\s@]+/g, "") || "成员";
}

/** 模型后缀：claude-opus-5-5 → Opus，gpt-6.2-astra → Astra，deepseek-chat → Chat；去掉产品线、纯数字版本号和日期 */
export function modelSuffix(modelId: string, company = ""): string {
  const tokens = modelId.split(/[-_/.:\s]+/).filter(Boolean);
  const kept = tokens.filter((t, i) => {
    const low = t.toLowerCase();
    if (/^\d+$/.test(t) || low === "latest") return false;
    if (i === 0 && (BRAND.test(low) || low === company.toLowerCase())) return false;
    return true;
  });
  if (kept.length === 0) return modelId.replace(/[\s@]+/g, "");
  return kept
    .slice(0, 2)
    .map((t) => t.charAt(0).toUpperCase() + t.slice(1))
    .join("-");
}

function baseName(provider: ProviderView | undefined, providerId: string, modelId: string): string {
  const company = companyOf(provider, providerId);
  return modelId ? `${company}-${modelSuffix(modelId, company)}` : company;
}

/** 默认名字：公司名-模型后缀，如 Anthropic-Opus、OpenAI-Astra、DeepSeek-Chat；重名时加 2、3… */
export function suggestName(provider: ProviderView | undefined, providerId: string, modelId: string, taken: string[]): string {
  const base = baseName(provider, providerId, modelId);
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}${i}`)) return `${base}${i}`;
}

/** 名字还是自动起的（没手改过）：换模型、换接入方式时跟着变 */
function isAutoName(name: string, provider: ProviderView | undefined, providerId: string, modelId: string): boolean {
  const base = baseName(provider, providerId, modelId);
  const n = name.trim();
  return n === "" || n === base || (n.startsWith(base) && /^\d+$/.test(n.slice(base.length)));
}


export function effortsOf(model: ModelInfo | undefined): Effort[] {
  return model && model.efforts.length > 0 ? model.efforts : ALL_EFFORTS;
}

function pickEffort(model: ModelInfo | undefined, current?: Effort): Effort {
  const list = effortsOf(model);
  if (current && list.includes(current)) return current;
  return model?.defaultEffort && list.includes(model.defaultEffort) ? model.defaultEffort : list.includes("medium") ? "medium" : (list[0] ?? "medium");
}

export function newDraft(provider: ProviderView, roles: Role[], taken: string[]): MemberDraft {
  const model = provider.models[0];
  const role = roles.find((r) => r.id === "implementer") ?? roles[0];
  return {
    providerId: provider.id,
    name: suggestName(provider, provider.id, model?.id ?? "", taken),
    model: model?.id ?? "",
    effort: pickEffort(model),
    roleIds: role ? [role.id] : [],
    roleExtra: "",
    permissionTier: role?.suggestedTier ?? "readonly",
    inheritPersonalSetup: true,
    scopeGlobs: [],
  };
}

export function draftFromCard(card: Card, taken: string[]): MemberDraft {
  let name = card.name;
  for (let i = 2; taken.includes(name); i++) name = `${card.name}${i}`;
  return {
    providerId: card.providerId,
    name,
    model: card.model,
    effort: card.effort,
    roleIds: [...card.roleIds],
    roleExtra: card.roleExtra,
    permissionTier: card.permissionTier,
    inheritPersonalSetup: card.inheritPersonalSetup,
    scopeGlobs: [],
  };
}

/** 返回第一个问题，没问题返回 null */
export function draftProblem(d: MemberDraft, taken: string[]): string | null {
  const name = d.name.trim();
  if (!name) return tr("名字不能为空", "Name can't be empty");
  if (/[\s@]/.test(name)) return tr("名字里不能有空格或 @", "Name can't contain spaces or @");
  if (taken.includes(name)) return tr(`名字「${name}」已被占用`, `The name “${name}” is already taken`);
  if (!d.model) return tr("请选择模型", "Choose a model");
  if (d.roleIds.length === 0 && !d.roleExtra.trim()) return tr("一个角色都没选时，请手写清楚定位", "With no role selected, describe the member's role in writing");
  return null;
}

export function DraftFields({
  draft,
  onChange,
  takenNames,
  showScope,
  showCardPicker,
  lockProvider,
}: {
  draft: MemberDraft;
  onChange: (d: MemberDraft) => void;
  takenNames: string[];
  showScope?: boolean;
  showCardPicker?: boolean;
  /** 已在群里的成员不能换接入方式 */
  lockProvider?: boolean;
}) {
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const cards = useApp((s) => s.cards);
  const [addingModel, setAddingModel] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const refreshModels = async () => {
    if (!provider) return;
    setRefreshingModels(true);
    try {
      await hub("refreshModels", provider.id);
    } catch {
      /* 已弹 toast */
    } finally {
      setRefreshingModels(false);
    }
  };
  const [manualId, setManualId] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [scopeText, setScopeText] = useState((draft.scopeGlobs ?? []).join("\n"));

  const provider = providers.find((p) => p.id === draft.providerId);
  const models = provider?.models ?? [];
  const model = models.find((m) => m.id === draft.model);
  const efforts = effortsOf(model);
  const set = (patch: Partial<MemberDraft>) => onChange({ ...draft, ...patch });
  const builtin = roles.filter((r) => r.builtin);
  const custom = roles.filter((r) => !r.builtin);
  const nameTaken = takenNames.includes(draft.name.trim());

  /** 名字没手改过时，换了接入方式或模型就按新的重新起 */
  const renamed = (providerId: string, modelId: string): string =>
    !lockProvider && isAutoName(draft.name, provider, draft.providerId, draft.model)
      ? suggestName(providers.find((x) => x.id === providerId), providerId, modelId, takenNames)
      : draft.name;
  const changeProvider = (id: string) => {
    const p = providers.find((x) => x.id === id);
    const m = p?.models[0];
    onChange({ ...draft, providerId: id, name: renamed(id, m?.id ?? ""), model: m?.id ?? "", effort: pickEffort(m, draft.effort) });
  };
  const changeModel = (id: string) => {
    const m = models.find((x) => x.id === id);
    set({ model: id, name: renamed(draft.providerId, id), effort: pickEffort(m, draft.effort) });
  };
  const toggleRole = (id: string, on: boolean) => {
    const roleIds = on ? [...draft.roleIds.filter((x) => x !== id), id] : draft.roleIds.filter((x) => x !== id);
    // 权限跟着几个角色里建议最高的走；都不选时保持原样
    set({ roleIds, permissionTier: suggestedTierFor(roles, roleIds) ?? draft.permissionTier });
  };
  const unknownRoleIds = draft.roleIds.filter((id) => !roles.some((r) => r.id === id));
  const addModel = async () => {
    const id = manualId.trim();
    if (!id || !provider) return;
    try {
      await hub("addManualModel", provider.id, { id });
      const list = await hub("listProviders");
      dispatch({ type: "hub", u: { type: "providers", providers: list } });
      const m = list.find((p) => p.id === provider.id)?.models.find((x) => x.id === id);
      set({ model: id, effort: pickEffort(m, draft.effort) });
      setManualId("");
      setAddingModel(false);
    } catch {
      /* 已弹 toast */
    }
  };
  const showPreview = async () => {
    try {
      setPreview(await hub("previewRoleCard", draft.roleIds, draft.roleExtra, draft.name.trim()));
    } catch {
      /* 已弹 toast */
    }
  };

  return (
    <div className="draft">
      {showCardPicker && cards.length > 0 && (
        <label className="field full">
          <span>{tr("从名片夹填充", "Fill from member cards")}</span>
          <select
            value=""
            onChange={(e) => {
              const c = cards.find((x) => x.id === e.target.value);
              if (c) {
                const d = draftFromCard(c, takenNames);
                onChange({ ...d, scopeGlobs: draft.scopeGlobs });
              }
            }}
          >
            <option value="">{tr("选一张名片…", "Pick a member card…")}</option>
            {cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.model} · {c.effort}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>{tr("接入方式", "Provider")}</span>
        <select value={draft.providerId} disabled={lockProvider} onChange={(e) => changeProvider(e.target.value)}>
          {!provider && <option value={draft.providerId}>{draft.providerId}{tr("（未接入）", " (not connected)")}</option>}
          {providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!providerUsable(p) && p.id !== draft.providerId}>
              {providerOptionLabel(p)}
              {providerUsable(p) ? "" : tr("（不可用）", " (unavailable)")}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{tr("名字（群内唯一）", "Name (unique in group)")}</span>
        <input className={nameTaken ? "invalid" : undefined} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        {nameTaken && <em className="field-err">{tr("这个名字已被占用", "This name is already taken")}</em>}
      </label>
      <div className="field">
        <span>
          {tr("模型", "Model")} {model?.source === "manual" && <Badge tone="warn">{tr("手动", "Manual")}</Badge>}
          {provider?.api && <Badge tone="info">{provider.label} · {tr(`${provider.api.kind === "anthropic" ? "Anthropic" : "OpenAI"} 格式`, `${provider.api.kind === "anthropic" ? "Anthropic" : "OpenAI"} format`)}</Badge>}
          {provider?.api && provider.api.toolSupport[draft.model] === "no" && <Badge tone="warn">{tr("只聊天", "Chat only")}</Badge>}
        </span>
        <div className="row-gap model-row">
          <select value={draft.model} onChange={(e) => changeModel(e.target.value)}>
            {!model && <option value={draft.model}>{draft.model ? tr(`${draft.model}（不在列表里）`, `${draft.model} (not in list)`) : tr("（没有可用模型）", "(no models available)")}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label && m.label !== m.id ? tr(`${m.label}（${m.id}）`, `${m.label} (${m.id})`) : m.id}
                {m.source === "manual" ? tr(" · 手动", " · manual") : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn icon"
            disabled={!provider || refreshingModels}
            onClick={() => void refreshModels()}
            title={
              provider?.discoveryError
                ? tr(`上次获取失败：${provider.discoveryError}。点一下重新获取`, `Last fetch failed: ${provider.discoveryError}. Click to retry`)
                : tr("重新获取模型列表", "Fetch the model list again")
            }
            aria-label={tr("刷新模型列表", "Refresh model list")}
          >
            {refreshingModels ? <ISpinner size={14} /> : <IRefresh size={14} />}
          </button>
        </div>
        {addingModel ? (
          <div className="row-gap">
            <input autoFocus placeholder={tr("模型 id，如 gpt-6.3-preview", "Model id, e.g. gpt-6.3-preview")} value={manualId} onChange={(e) => setManualId(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addModel()} />
            <button className="btn sm" onClick={() => void addModel()} disabled={!manualId.trim()}>
              {tr("添加", "Add")}
            </button>
            <button className="btn sm ghost" onClick={() => setAddingModel(false)}>
              {tr("取消", "Cancel")}
            </button>
          </div>
        ) : (
          <button className="link-btn" onClick={() => setAddingModel(true)} disabled={!provider}>
            {tr("手动添加模型 id", "Add a model id manually")}
          </button>
        )}
      </div>
      <label className="field">
        <span>{tr("推理强度", "Reasoning effort")}</span>
        <select value={draft.effort} onChange={(e) => set({ effort: e.target.value as Effort })}>
          {!efforts.includes(draft.effort) && <option value={draft.effort}>{draft.effort}{tr("（该模型不支持）", " (not supported by this model)")}</option>}
          {efforts.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </label>
      <div className="field full">
        <span>{tr("角色（可多选；一个都不选就是手写角色）", "Roles (pick any; pick none to write your own)")}</span>
        <div className="role-checks" role="group" aria-label={tr("角色", "Roles")}>
          {[...builtin, ...custom].map((r) => {
            const on = draft.roleIds.includes(r.id);
            return (
              <label key={r.id} className={cx("role-check", on && "on")} title={r.prompt}>
                <input type="checkbox" checked={on} onChange={(e) => toggleRole(r.id, e.target.checked)} />
                {roleLabel(r)}
                {!r.builtin && <small>{tr("自定义", "Custom")}</small>}
              </label>
            );
          })}
          {unknownRoleIds.map((id) => (
            <label key={id} className="role-check on unknown" title={tr("这个角色已经从角色库删掉了", "This role has been deleted from Roles")}>
              <input type="checkbox" checked onChange={() => toggleRole(id, false)} />
              {tr(`未知角色（${id}）`, `Unknown role (${id})`)}
            </label>
          ))}
        </div>
      </div>
      <label className="field">
        <span>{tr("权限", "Permissions")}</span>
        <select value={draft.permissionTier} onChange={(e) => set({ permissionTier: e.target.value as PermissionTier })}>
          {PERMISSION_ORDER.map((t) => (
            <option key={t} value={t}>
              {PERMISSION_LABEL[t]}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{tr("上下文上限", "Context limit")}</span>
        <select value={draft.contextLimit ?? ""} onChange={(e) => set({ contextLimit: e.target.value === "" ? undefined : Number(e.target.value) })}>
          <option value="">{tr("跟随群设置（默认 25 万）", "Group setting (default 250k)")}</option>
          {[50_000, 75_000, 100_000, 125_000, 150_000, 200_000, 250_000, 300_000, 400_000, 500_000, 750_000, 1_000_000].map((n) => (
            <option key={n} value={n}>{new Intl.NumberFormat().format(n)} tokens</option>
          ))}
          <option value={0}>{tr("不限 token", "No token cap")}</option>
        </select>
      </label>
      <label className="field full">
        <span>{draft.roleIds.length === 0 ? tr("角色定位（手写）", "Role (written by you)") : tr("在角色上补充", "Additions to the role")}</span>
        <textarea
          rows={2}
          value={draft.roleExtra}
          placeholder={draft.roleIds.length === 0 ? tr("这个成员负责什么、怎么做", "What this member is responsible for and how it works") : tr("可选，如：只管 src/pages 下的页面", "Optional, e.g. only handles pages under src/pages")}
          onChange={(e) => set({ roleExtra: e.target.value })}
        />
      </label>
      {showScope && (
        <label className="field full">
          <span>{tr("负责范围（glob，每行或逗号分隔一个；只读成员留空）", "Scope (globs, one per line or comma-separated; leave empty for read-only members)")}</span>
          <textarea
            rows={2}
            className="mono"
            value={scopeText}
            placeholder="src/pages/**"
            onChange={(e) => {
              setScopeText(e.target.value);
              set({ scopeGlobs: splitGlobs(e.target.value) });
            }}
          />
        </label>
      )}
      {provider?.api ? (
        <div className="field full">
          <span className="hint">
            {provider.api.toolSupport[draft.model] === "no"
              ? tr(
                  "这个模型测出来不支持工具调用：它只能发言，Hub 用它每轮的最终回答代发到群里。",
                  "Testing showed this model doesn't support tool calls. It can only talk; the Hub auto-posts its final answer each turn to the group.",
                )
              : tr(
                  "API 成员由应用自己调厂商接口、自己跑工具循环（群聊工具 + 工作目录里的文件工具，按权限档位开放），不经过本机 CLI。",
                  "API members are run by the app itself: it calls the vendor API and runs the tool loop (group chat tools plus file tools in the working directory, enabled by permission tier), without a local CLI.",
                )}
          </span>
        </div>
      ) : (
      <div className="field full">
        <label className="check">
          <input type="checkbox" checked={draft.inheritPersonalSetup ?? true} onChange={(e) => set({ inheritPersonalSetup: e.target.checked })} /> {tr("带上我的插件、MCP 和技能（推荐）", "Bring my plugins, MCP servers and skills (recommended)")}
        </label>
        <span className="hint">
          {setupDisclosure(draft.providerId, draft.inheritPersonalSetup ?? true)}
          {draft.inheritPersonalSetup === false
            ? tr(" 省 token，但成员用不了你装的插件和 MCP（比如 Codex 的电脑操作）。", " Saves tokens, but the member can't use your installed plugins and MCP servers (such as Codex computer use).")
            : ""}
        </span>
      </div>
      )}
      <div className="field full">
        <div className="row-gap">
          <button className="btn sm" onClick={() => void showPreview()}>
            {tr("预览角色卡", "Preview role card")}
          </button>
          {preview !== null && (
            <button className="btn sm ghost" onClick={() => setPreview(null)}>
              {tr("收起", "Hide")}
            </button>
          )}
        </div>
        {preview !== null && <pre className="role-preview">{preview}</pre>}
      </div>
    </div>
  );
}

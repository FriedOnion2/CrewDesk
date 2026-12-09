// 成员配置表单：建群向导、拉人、编辑成员共用。
import { useState } from "react";
import type { Card, Effort, MemberDraft, ModelInfo, PermissionTier, ProviderView, Role } from "../../../shared/types.js";
import { PERMISSION_LABEL, PERMISSION_ORDER } from "../../../shared/types.js";
import { hub } from "../actions";
import { dispatch, useApp } from "../store";
import { ALL_EFFORTS, providerFamily, providerOptionLabel, splitGlobs, providerUsable } from "../util";
import { Badge } from "./common";

const NAME_POOL: Record<string, string[]> = {
  claude: ["Opus", "Sonnet", "Haiku", "Clay", "Sienna"],
  codex: ["Astra", "Sol", "Vega", "Lyra", "Orion"],
  agy: ["Neon", "Carbon", "Argon", "Xenon", "Helium"],
  other: ["Alpha", "Beta", "Gamma", "Delta"],
};

export function suggestName(providerId: string, label: string, taken: string[]): string {
  for (const n of NAME_POOL[providerFamily(providerId)] ?? []) if (!taken.includes(n)) return n;
  for (let i = 1; ; i++) {
    const n = `${label}${i}`;
    if (!taken.includes(n)) return n;
  }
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
    name: suggestName(provider.id, provider.label, taken),
    model: model?.id ?? "",
    effort: pickEffort(model),
    roleId: role?.id ?? null,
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
    roleId: card.roleId,
    roleExtra: card.roleExtra,
    permissionTier: card.permissionTier,
    inheritPersonalSetup: card.inheritPersonalSetup,
    scopeGlobs: [],
  };
}

/** 返回第一个问题，没问题返回 null */
export function draftProblem(d: MemberDraft, taken: string[]): string | null {
  const name = d.name.trim();
  if (!name) return "名字不能为空";
  if (/[\s@]/.test(name)) return "名字里不能有空格或 @";
  if (taken.includes(name)) return `名字「${name}」已被占用`;
  if (!d.model) return "请选择模型";
  if (d.roleId === null && !d.roleExtra.trim()) return "手写角色时请写清楚定位";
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

  const changeProvider = (id: string) => {
    const p = providers.find((x) => x.id === id);
    const m = p?.models[0];
    onChange({ ...draft, providerId: id, model: m?.id ?? "", effort: pickEffort(m, draft.effort) });
  };
  const changeModel = (id: string) => {
    const m = models.find((x) => x.id === id);
    set({ model: id, effort: pickEffort(m, draft.effort) });
  };
  const changeRole = (v: string) => {
    if (v === "") return set({ roleId: null });
    const r = roles.find((x) => x.id === v);
    set({ roleId: v, permissionTier: r?.suggestedTier ?? draft.permissionTier });
  };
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
      setPreview(await hub("previewRoleCard", draft.roleId, draft.roleExtra, draft.name.trim()));
    } catch {
      /* 已弹 toast */
    }
  };

  return (
    <div className="draft">
      {showCardPicker && cards.length > 0 && (
        <label className="field full">
          <span>从名片夹填充</span>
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
            <option value="">选一张名片…</option>
            {cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.model} · {c.effort}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>接入方式</span>
        <select value={draft.providerId} disabled={lockProvider} onChange={(e) => changeProvider(e.target.value)}>
          {!provider && <option value={draft.providerId}>{draft.providerId}（未接入）</option>}
          {providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!providerUsable(p) && p.id !== draft.providerId}>
              {providerOptionLabel(p)}
              {providerUsable(p) ? "" : "（不可用）"}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>名字（群内唯一）</span>
        <input className={nameTaken ? "invalid" : undefined} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        {nameTaken && <em className="field-err">这个名字已被占用</em>}
      </label>
      <div className="field">
        <span>
          模型 {model?.source === "manual" && <Badge tone="warn">手动</Badge>}
          {provider?.api && <Badge tone="info">{provider.label} · {provider.api.kind === "anthropic" ? "Anthropic" : "OpenAI"} 格式</Badge>}
          {provider?.api && provider.api.toolSupport[draft.model] === "no" && <Badge tone="warn">只聊天</Badge>}
        </span>
        <div className="row-gap">
          <select value={draft.model} onChange={(e) => changeModel(e.target.value)}>
            {!model && <option value={draft.model}>{draft.model ? `${draft.model}（不在列表里）` : "（没有可用模型）"}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label && m.label !== m.id ? `${m.label}（${m.id}）` : m.id}
                {m.source === "manual" ? " · 手动" : ""}
              </option>
            ))}
          </select>
        </div>
        {addingModel ? (
          <div className="row-gap">
            <input autoFocus placeholder="模型 id，如 gpt-6.3-preview" value={manualId} onChange={(e) => setManualId(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addModel()} />
            <button className="btn sm" onClick={() => void addModel()} disabled={!manualId.trim()}>
              添加
            </button>
            <button className="btn sm ghost" onClick={() => setAddingModel(false)}>
              取消
            </button>
          </div>
        ) : (
          <button className="link-btn" onClick={() => setAddingModel(true)} disabled={!provider}>
            手动添加模型 id
          </button>
        )}
      </div>
      <label className="field">
        <span>推理强度</span>
        <select value={draft.effort} onChange={(e) => set({ effort: e.target.value as Effort })}>
          {!efforts.includes(draft.effort) && <option value={draft.effort}>{draft.effort}（该模型不支持）</option>}
          {efforts.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>角色</span>
        <select value={draft.roleId ?? ""} onChange={(e) => changeRole(e.target.value)}>
          <optgroup label="内置">
            {builtin.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </optgroup>
          {custom.length > 0 && (
            <optgroup label="自定义">
              {custom.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </optgroup>
          )}
          {draft.roleId !== null && !roles.some((r) => r.id === draft.roleId) && <option value={draft.roleId}>未知角色（{draft.roleId}）</option>}
          <option value="">手写</option>
        </select>
      </label>
      <label className="field">
        <span>权限</span>
        <select value={draft.permissionTier} onChange={(e) => set({ permissionTier: e.target.value as PermissionTier })}>
          {PERMISSION_ORDER.map((t) => (
            <option key={t} value={t}>
              {PERMISSION_LABEL[t]}
            </option>
          ))}
        </select>
      </label>
      <label className="field full">
        <span>{draft.roleId === null ? "角色定位（手写）" : "在角色上补充"}</span>
        <textarea rows={2} value={draft.roleExtra} placeholder={draft.roleId === null ? "这个成员负责什么、怎么做" : "可选，如：兼做 UI 验收"} onChange={(e) => set({ roleExtra: e.target.value })} />
      </label>
      {showScope && (
        <label className="field full">
          <span>负责范围（glob，每行或逗号分隔一个；只读成员留空）</span>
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
              ? "这个模型测出来不支持工具调用：它只能发言，Hub 用它每轮的最终回答代发到群里。"
              : "API 成员由应用自己调厂商接口、自己跑工具循环（群聊工具 + 工作目录里的文件工具，按权限档位开放），不经过本机 CLI。"}
          </span>
        </div>
      ) : (
      <div className="field full">
        <label className="check">
          <input type="checkbox" checked={draft.inheritPersonalSetup ?? true} onChange={(e) => set({ inheritPersonalSetup: e.target.checked })} /> 带上我的插件、MCP 和技能（推荐）
          {draft.inheritPersonalSetup === false && <span className="hint">精简模式：省 token，但成员用不了你装的插件和 MCP（比如 Codex 的电脑操作）</span>}
        </label>
      </div>
      )}
      <div className="field full">
        <div className="row-gap">
          <button className="btn sm" onClick={() => void showPreview()}>
            预览角色卡
          </button>
          {preview !== null && (
            <button className="btn sm ghost" onClick={() => setPreview(null)}>
              收起
            </button>
          )}
        </div>
        {preview !== null && <pre className="role-preview">{preview}</pre>}
      </div>
    </div>
  );
}

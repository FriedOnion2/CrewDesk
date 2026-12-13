import { useState } from "react";
import { API_KIND_LABEL } from "../../../../shared/api-providers.js";
import type { ProviderView } from "../../../../shared/types.js";
import { confirmDialog, hub, toast } from "../../actions";
import { useApp } from "../../store";
import { providerColor, providerFamily } from "../../util";
import { Badge, Modal, Segmented, VendorGlyph } from "../common";
import { IAlert, IEdit, IPlus, IRefresh, ISpinner } from "../icons";
import { ApiImportModal } from "./ApiImportModal";
import { AcpAgentModal } from "./AcpAgentModal";
import { formatArgs } from "../../../../shared/acp-agents.js";
import { plural, tr } from "../../../../shared/i18n.js";

function ProviderBlock({ p, onEdit }: { p: ProviderView; onEdit: (p: ProviderView) => void }) {
  const [refreshing, setRefreshing] = useState(false);
  const [id, setId] = useState("");
  const [label, setLabel] = useState("");
  const [savingConc, setSavingConc] = useState(false);

  const setConcurrency = async (n: number) => {
    setSavingConc(true);
    try {
      await hub("setProviderConcurrency", p.id, n);
    } catch {
      /* 已弹 toast */
    } finally {
      setSavingConc(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      await hub("refreshModels", p.id);
    } catch {
      /* 已弹 toast */
    } finally {
      setRefreshing(false);
    }
  };
  const add = async () => {
    if (!id.trim()) return;
    try {
      await hub("addManualModel", p.id, { id: id.trim(), label: label.trim() || undefined });
      setId("");
      setLabel("");
    } catch {
      /* 已弹 toast */
    }
  };
  const removeApi = async () => {
    const method = p.acp ? "deleteAcpAgent" : "deleteApiProvider";
    try {
      const r = await hub(method, p.id);
      if (r.deleted) return toast(tr(`已删除「${p.label}」`, `Deleted "${p.label}"`), "info");
      const who = r.usedBy.map((u) => tr(`「${u.groupName}」的 ${u.memberName}`, `${u.memberName} in "${u.groupName}"`)).join(tr("、", ", "));
      const ok = await confirmDialog({
        title: tr(`还有 ${r.usedBy.length} 个成员在用「${p.label}」`, `${plural(r.usedBy.length, "member")} still using "${p.label}"`),
        message: tr(
          `${who} 用的是这个接入。删掉后它们被叫醒时会报错「没有找到接入方式」，需要换个模型或移出群。${p.acp ? "" : "加密保存的 Key 也会一起删掉。"}确定删除？`,
          `${who} ${r.usedBy.length === 1 ? "uses" : "use"} this provider. After deletion, waking ${r.usedBy.length === 1 ? "it" : "them"} will fail with "provider not found" until you switch the model or remove ${r.usedBy.length === 1 ? "it" : "them"} from the group. ${p.acp ? "" : "The encrypted key will be deleted too. "}Delete anyway?`,
        ),
        okText: tr("仍然删除", "Delete anyway"),
        danger: true,
      });
      if (ok) {
        await hub(method, p.id, true);
        toast(tr(`已删除「${p.label}」`, `Deleted "${p.label}"`), "info");
      }
    } catch {
      /* 已弹 toast */
    }
  };
  const remove = async (modelId: string) => {
    const ok = await confirmDialog({
      title: tr("删除手动模型？", "Delete manual model?"),
      message: tr(`从 ${p.label} 里删除 ${modelId}。已经在用它的成员不受影响。`, `Remove ${modelId} from ${p.label}. Members already using it are not affected.`),
      okText: tr("删除", "Delete"),
      danger: true,
    });
    if (ok) hub("removeManualModel", p.id, modelId).catch(() => {});
  };

  return (
    <section className="prov">
      <div className="prov-head">
        <span className="prov-mark" style={{ color: providerColor(p.id, 0) }}>
          <VendorGlyph family={providerFamily(p.id)} size={14} />
        </span>
        <div className="prov-title">
          <b>
            {p.label}
            {p.api && <Badge tone="info">{API_KIND_LABEL[p.api.kind]} API</Badge>}
            {p.acp && <Badge tone="info">ACP</Badge>}
          </b>
          <span className="mono">{p.api ? p.api.baseUrl : p.acp ? `${p.acp.command} ${formatArgs(p.acp.args)}` : p.id}</span>
        </div>
        {p.loaded ? (
          <Badge tone="ok" dot>
            {tr(`${p.models.length} 个模型`, plural(p.models.length, "model"))}
          </Badge>
        ) : (
          <Badge tone="mute">{tr("未刷新", "Not refreshed")}</Badge>
        )}
        <span className="grow" />
        {p.api || p.acp ? (
          <>
            <button className="btn sm" onClick={() => onEdit(p)}>
              <IEdit size={14} />
              {tr("编辑", "Edit")}
            </button>
            <button className="btn sm danger-ghost" onClick={() => void removeApi()}>
              {tr("删除", "Delete")}
            </button>
          </>
        ) : (
          <button className="btn sm" disabled={refreshing} onClick={() => void refresh()}>
            {refreshing ? <ISpinner size={14} /> : <IRefresh size={14} />}
            {refreshing ? tr("刷新中…", "Refreshing…") : tr("刷新模型", "Refresh models")}
          </button>
        )}
      </div>
      {p.api && (
        <div className="prov-api">
          <span>
            Key <b className="mono">{p.api.keyHint}</b>
          </span>
          <span>{tr(`每轮最多 ${p.api.maxSteps} 步`, `Up to ${plural(p.api.maxSteps, "step")} per turn`)}</span>
          <span>
            {tr("最大输出 ", "Max output: ")}
            {p.api.maxOutputTokens ? tr(`${p.api.maxOutputTokens} token`, `${p.api.maxOutputTokens} tokens`) : tr("厂商默认", "vendor default")}
          </span>
          <span className="mute">{tr("不经过本机 CLI，应用直接调用", "Called directly by the app, not through a local CLI")}</span>
        </div>
      )}
      {p.cli && (
        <div className="prov-api prov-cli">
          <span>
            {tr("用的是 ", "Using ")}
            <b className="mono">{p.cli.version ? `v${p.cli.version}` : tr("版本未知", "unknown version")}</b>
          </span>
          <span className="mono prov-cli-path" title={p.cli.path}>
            {p.cli.path}
          </span>
          <span className="mute">{p.cli.how}</span>
          {p.cli.others.length > 0 && (
            <span className="mute" title={p.cli.others
                .map((o) => tr(`${o.version ? `v${o.version}` : "版本未知"}  ${o.path}（${o.how}）`, `${o.version ? `v${o.version}` : "unknown version"}  ${o.path} (${o.how})`))
                .join("\n")}
            >
              {tr(
                `本机还有 ${p.cli.others.map((o) => (o.version ? `v${o.version}` : "版本未知")).join("、")}，用的是最新的`,
                `Also installed: ${p.cli.others.map((o) => (o.version ? `v${o.version}` : "unknown version")).join(", ")}; using the newest`,
              )}
            </span>
          )}
        </div>
      )}
      <div className="prov-conc">
        <div>
          <b>{tr("同时最多跑", "Max concurrent")}</b>
          <p className="hint">{tr("同一账号的额度是共享的；超出的成员排队。", "Quota is shared across one account; extra members wait in a queue.")}</p>
        </div>
        <Segmented
          label={tr("同时最多跑几个成员", "Max members running at once")}
          value={p.maxConcurrent ?? 1}
          disabled={savingConc}
          onChange={(n) => void setConcurrency(n)}
          options={[1, 2, 3].map((n) => ({ value: n, label: tr(`${n} 个`, String(n)) }))}
        />
      </div>
      {p.discoveryError && (
        <div className="inline-alert warn">
          <IAlert size={14} />
          <span>{tr(`读取模型列表失败：${p.discoveryError}`, `Couldn't read the model list: ${p.discoveryError}`)}</span>
        </div>
      )}
      <table className="models">
        <thead>
          <tr>
            <th>{tr("模型 id", "Model id")}</th>
            <th>{tr("名称", "Name")}</th>
            <th>{tr("来源", "Source")}</th>
            <th>{p.api ? tr("上下文", "Context") : tr("推理强度", "Reasoning effort")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {p.models.map((m) => (
            <tr key={m.id}>
              <td className="mono">{m.id}</td>
              <td>{m.label}</td>
              <td>
                {m.source === "manual" ? (
                  <Badge tone="warn">{tr("手动", "Manual")}</Badge>
                ) : (
                  <Badge tone="info">{p.api ? tr("导入时选的", "Picked on import") : tr("自动发现", "Discovered")}</Badge>
                )}
                {p.api?.toolSupport[m.id] === "no" && <Badge tone="warn">{tr("只聊天", "Chat only")}</Badge>}
              </td>
              <td>
                {p.api ? (
                  <span className="mute">{m.contextWindow ? tr(`上下文 ${Math.round(m.contextWindow / 1000)}k`, `${Math.round(m.contextWindow / 1000)}k context`) : "—"}</span>
                ) : m.efforts.length === 0 ? (
                  <span className="mute">{tr("未声明（全部可选）", "Not declared (all available)")}</span>
                ) : (
                  m.efforts.map((e) => (
                    <span key={e} className={m.defaultEffort === e ? "effort def" : "effort"} title={m.defaultEffort === e ? tr("默认", "Default") : undefined}>
                      {e}
                    </span>
                  ))
                )}
              </td>
              <td>
                {m.source === "manual" && (
                  <button className="btn xs danger-ghost" onClick={() => void remove(m.id)}>
                    {tr("删除", "Delete")}
                  </button>
                )}
              </td>
            </tr>
          ))}
          {p.models.length === 0 && (
            <tr>
              <td colSpan={5} className="mute">
                {tr("还没有模型", "No models yet")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="row-gap add-model">
        <input className="mono" placeholder={tr("手动添加模型 id", "Add a model id manually")} value={id} onChange={(e) => setId(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <input placeholder={tr("显示名（可选）", "Display name (optional)")} value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <button className="btn sm" disabled={!id.trim()} onClick={() => void add()}>
          {tr("添加", "Add")}
        </button>
      </div>
    </section>
  );
}

export function ProvidersPage({ onClose }: { onClose: () => void }) {
  const providers = useApp((s) => s.providers);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState<ProviderView | "new" | null>(null);
  const [acpEditing, setAcpEditing] = useState<ProviderView | "new" | null>(null);
  const cli = providers.filter((p) => !p.api && !p.acp);
  const apis = providers.filter((p) => p.api);
  const acps = providers.filter((p) => p.acp);
  const edit = (p: ProviderView) => (p.acp ? setAcpEditing(p) : setImporting(p));
  const refreshAll = async () => {
    setBusy(true);
    try {
      await hub("refreshModels");
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      noAutoFocus
      title={tr("模型与接入", "Models & providers")}
      subtitle={tr(
        "本机的 CLI、自定义 ACP 智能体和导入的 API 模型，它们的模型列表，以及每家同时能跑几个成员。",
        "CLIs on this machine, custom ACP agents and imported API models: their model lists, and how many members each can run at once.",
      )}
      // 导入弹窗开着时 Esc 只关导入弹窗
      onClose={importing || acpEditing ? () => undefined : onClose}
      footer={
        <>
          <span className="hint grow">
            {tr("CLI 的模型列表由各家 CLI 自己报告；新模型没出现时可以先手动添加 id。", "Each CLI reports its own model list; if a new model is missing, add its id manually.")}
          </span>
          <button className="btn" onClick={() => setImporting("new")}>
            <IPlus size={14} />
            {tr("导入 API 模型", "Import API models")}
          </button>
          <button className="btn" disabled={busy} onClick={() => void refreshAll()}>
            {busy ? tr("刷新中…", "Refreshing…") : tr("全部刷新", "Refresh all")}
          </button>
        </>
      }
    >
      {providers.length === 0 && <p className="mute">{tr("还没有接入方式。", "No providers yet.")}</p>}
      {cli.map((p) => (
        <ProviderBlock key={p.id} p={p} onEdit={edit} />
      ))}
      <div className="prov-section">
        <div>
          <h3>{tr("自定义 ACP 智能体", "Custom ACP agents")}</h3>
          <p className="hint">
            {tr(
              "本机任何支持 Agent Client Protocol 的命令行工具（Gemini CLI、Qwen Code、OpenCode、Goose…）。填上启动命令就能拉进群，会话、权限请求、工具调用都走 ACP。",
              "Any command-line tool on this machine that supports the Agent Client Protocol (Gemini CLI, Qwen Code, OpenCode, Goose…). Enter its launch command to add it to groups; sessions, permission requests and tool calls all go over ACP.",
            )}
          </p>
        </div>
        <button className="btn sm" onClick={() => setAcpEditing("new")}>
          <IPlus size={14} />
          {tr("添加智能体", "Add agent")}
        </button>
      </div>
      {acps.length === 0 && <p className="mute prov-empty">
          {tr(
            "还没有添加。点「添加智能体」，选一个常见写法或填自己的命令，先测试启动再保存。",
            "None added yet. Click \"Add agent\", pick a common setup or enter your own command, then test-launch before saving.",
          )}
        </p>}
      {acps.map((p) => (
        <ProviderBlock key={p.id} p={p} onEdit={edit} />
      ))}
      <div className="prov-section">
        <div>
          <h3>{tr("导入的 API 模型", "Imported API models")}</h3>
          <p className="hint">
            {tr(
              "任意厂商的 OpenAI 兼容或 Anthropic 兼容接口（DeepSeek、Kimi、通义、GLM、OpenRouter、自建网关…）。应用自己调用、自己跑工具循环，每个导入是一个独立的接入方式。",
              "Any vendor's OpenAI-compatible or Anthropic-compatible endpoint (DeepSeek, Kimi, Qwen, GLM, OpenRouter, your own gateway…). The app calls it and runs the tool loop itself; each import is a separate provider.",
            )}
          </p>
        </div>
        <button className="btn sm primary" onClick={() => setImporting("new")}>
          <IPlus size={14} />
          {tr("导入 API 模型", "Import API models")}
        </button>
      </div>
      {apis.length === 0 && <p className="mute prov-empty">
          {tr(
            "还没有导入。点「导入 API 模型」，粘贴连接信息或手填 Base URL 和 Key。",
            "Nothing imported yet. Click \"Import API models\" and paste connection info, or enter the Base URL and key by hand.",
          )}
        </p>}
      {apis.map((p) => (
        <ProviderBlock key={p.id} p={p} onEdit={edit} />
      ))}
      {importing && <ApiImportModal editing={importing === "new" ? undefined : importing} onClose={() => setImporting(null)} />}
      {acpEditing && <AcpAgentModal editing={acpEditing === "new" ? undefined : acpEditing} onClose={() => setAcpEditing(null)} />}
    </Modal>
  );
}

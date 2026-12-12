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
      if (r.deleted) return toast(`已删除「${p.label}」`, "info");
      const who = r.usedBy.map((u) => `「${u.groupName}」的 ${u.memberName}`).join("、");
      const ok = await confirmDialog({
        title: `还有 ${r.usedBy.length} 个成员在用「${p.label}」`,
        message: `${who} 用的是这个接入。删掉后它们被叫醒时会报错「没有找到接入方式」，需要换个模型或移出群。${p.acp ? "" : "加密保存的 Key 也会一起删掉。"}确定删除？`,
        okText: "仍然删除",
        danger: true,
      });
      if (ok) {
        await hub(method, p.id, true);
        toast(`已删除「${p.label}」`, "info");
      }
    } catch {
      /* 已弹 toast */
    }
  };
  const remove = async (modelId: string) => {
    const ok = await confirmDialog({ title: "删除手动模型？", message: `从 ${p.label} 里删除 ${modelId}。已经在用它的成员不受影响。`, okText: "删除", danger: true });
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
            {p.models.length} 个模型
          </Badge>
        ) : (
          <Badge tone="mute">未刷新</Badge>
        )}
        <span className="grow" />
        {p.api || p.acp ? (
          <>
            <button className="btn sm" onClick={() => onEdit(p)}>
              <IEdit size={14} />
              编辑
            </button>
            <button className="btn sm danger-ghost" onClick={() => void removeApi()}>
              删除
            </button>
          </>
        ) : (
          <button className="btn sm" disabled={refreshing} onClick={() => void refresh()}>
            {refreshing ? <ISpinner size={14} /> : <IRefresh size={14} />}
            {refreshing ? "刷新中…" : "刷新模型"}
          </button>
        )}
      </div>
      {p.api && (
        <div className="prov-api">
          <span>
            Key <b className="mono">{p.api.keyHint}</b>
          </span>
          <span>每轮最多 {p.api.maxSteps} 步</span>
          <span>最大输出 {p.api.maxOutputTokens ? `${p.api.maxOutputTokens} token` : "厂商默认"}</span>
          <span className="mute">不经过本机 CLI，应用直接调用</span>
        </div>
      )}
      {p.cli && (
        <div className="prov-api prov-cli">
          <span>
            用的是 <b className="mono">{p.cli.version ? `v${p.cli.version}` : "版本未知"}</b>
          </span>
          <span className="mono prov-cli-path" title={p.cli.path}>
            {p.cli.path}
          </span>
          <span className="mute">{p.cli.how}</span>
          {p.cli.others.length > 0 && (
            <span className="mute" title={p.cli.others.map((o) => `${o.version ? `v${o.version}` : "版本未知"}  ${o.path}（${o.how}）`).join("\n")}>
              本机还有 {p.cli.others.map((o) => (o.version ? `v${o.version}` : "版本未知")).join("、")}，用的是最新的
            </span>
          )}
        </div>
      )}
      <div className="prov-conc">
        <div>
          <b>同时最多跑</b>
          <p className="hint">同一账号的额度是共享的；超出的成员排队。</p>
        </div>
        <Segmented
          label="同时最多跑几个成员"
          value={p.maxConcurrent ?? 1}
          disabled={savingConc}
          onChange={(n) => void setConcurrency(n)}
          options={[1, 2, 3].map((n) => ({ value: n, label: `${n} 个` }))}
        />
      </div>
      {p.discoveryError && (
        <div className="inline-alert warn">
          <IAlert size={14} />
          <span>读取模型列表失败：{p.discoveryError}</span>
        </div>
      )}
      <table className="models">
        <thead>
          <tr>
            <th>模型 id</th>
            <th>名称</th>
            <th>来源</th>
            <th>{p.api ? "上下文" : "推理强度"}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {p.models.map((m) => (
            <tr key={m.id}>
              <td className="mono">{m.id}</td>
              <td>{m.label}</td>
              <td>
                {m.source === "manual" ? <Badge tone="warn">手动</Badge> : <Badge tone="info">{p.api ? "导入时选的" : "自动发现"}</Badge>}
                {p.api?.toolSupport[m.id] === "no" && <Badge tone="warn">只聊天</Badge>}
              </td>
              <td>
                {p.api ? (
                  <span className="mute">{m.contextWindow ? `上下文 ${Math.round(m.contextWindow / 1000)}k` : "—"}</span>
                ) : m.efforts.length === 0 ? (
                  <span className="mute">未声明（全部可选）</span>
                ) : (
                  m.efforts.map((e) => (
                    <span key={e} className={m.defaultEffort === e ? "effort def" : "effort"} title={m.defaultEffort === e ? "默认" : undefined}>
                      {e}
                    </span>
                  ))
                )}
              </td>
              <td>
                {m.source === "manual" && (
                  <button className="btn xs danger-ghost" onClick={() => void remove(m.id)}>
                    删除
                  </button>
                )}
              </td>
            </tr>
          ))}
          {p.models.length === 0 && (
            <tr>
              <td colSpan={5} className="mute">
                还没有模型
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="row-gap add-model">
        <input className="mono" placeholder="手动添加模型 id" value={id} onChange={(e) => setId(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <input placeholder="显示名（可选）" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <button className="btn sm" disabled={!id.trim()} onClick={() => void add()}>
          添加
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
      title="模型与接入"
      subtitle="本机的 CLI、自定义 ACP 智能体和导入的 API 模型，它们的模型列表，以及每家同时能跑几个成员。"
      // 导入弹窗开着时 Esc 只关导入弹窗
      onClose={importing || acpEditing ? () => undefined : onClose}
      footer={
        <>
          <span className="hint grow">CLI 的模型列表由各家 CLI 自己报告；新模型没出现时可以先手动添加 id。</span>
          <button className="btn" onClick={() => setImporting("new")}>
            <IPlus size={14} />
            导入 API 模型
          </button>
          <button className="btn" disabled={busy} onClick={() => void refreshAll()}>
            {busy ? "刷新中…" : "全部刷新"}
          </button>
        </>
      }
    >
      {providers.length === 0 && <p className="mute">还没有接入方式。</p>}
      {cli.map((p) => (
        <ProviderBlock key={p.id} p={p} onEdit={edit} />
      ))}
      <div className="prov-section">
        <div>
          <h3>自定义 ACP 智能体</h3>
          <p className="hint">本机任何支持 Agent Client Protocol 的命令行工具（Gemini CLI、Qwen Code、OpenCode、Goose…）。填上启动命令就能拉进群，会话、权限请求、工具调用都走 ACP。</p>
        </div>
        <button className="btn sm" onClick={() => setAcpEditing("new")}>
          <IPlus size={14} />
          添加智能体
        </button>
      </div>
      {acps.length === 0 && <p className="mute prov-empty">还没有添加。点「添加智能体」，选一个常见写法或填自己的命令，先测试启动再保存。</p>}
      {acps.map((p) => (
        <ProviderBlock key={p.id} p={p} onEdit={edit} />
      ))}
      <div className="prov-section">
        <div>
          <h3>导入的 API 模型</h3>
          <p className="hint">任意厂商的 OpenAI 兼容或 Anthropic 兼容接口（DeepSeek、Kimi、通义、GLM、OpenRouter、自建网关…）。应用自己调用、自己跑工具循环，每个导入是一个独立的接入方式。</p>
        </div>
        <button className="btn sm primary" onClick={() => setImporting("new")}>
          <IPlus size={14} />
          导入 API 模型
        </button>
      </div>
      {apis.length === 0 && <p className="mute prov-empty">还没有导入。点「导入 API 模型」，粘贴连接信息或手填 Base URL 和 Key。</p>}
      {apis.map((p) => (
        <ProviderBlock key={p.id} p={p} onEdit={edit} />
      ))}
      {importing && <ApiImportModal editing={importing === "new" ? undefined : importing} onClose={() => setImporting(null)} />}
      {acpEditing && <AcpAgentModal editing={acpEditing === "new" ? undefined : acpEditing} onClose={() => setAcpEditing(null)} />}
    </Modal>
  );
}

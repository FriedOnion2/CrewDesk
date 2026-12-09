// 加或改一个自定义 ACP 智能体：填启动命令 → 测试启动（只握手，不花额度）→ 保存。
import { useState } from "react";
import { ACP_PRESETS, formatArgs, parseArgs, type AcpTestResult } from "../../../../shared/acp-agents.js";
import type { ProviderView } from "../../../../shared/types.js";
import { hub, toast } from "../../actions";
import { cx } from "../../util";
import { Badge, Modal } from "../common";
import { IPlay, ISpinner } from "../icons";

export function AcpAgentModal({ editing, onClose }: { editing?: ProviderView; onClose: () => void }) {
  const acp = editing?.acp;
  const [name, setName] = useState(editing?.label ?? "");
  const [command, setCommand] = useState(acp?.command ?? "");
  const [argLine, setArgLine] = useState(acp ? formatArgs(acp.args) : "");
  const [modelLine, setModelLine] = useState(acp?.models.join(", ") ?? "");
  const [test, setTest] = useState<AcpTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const args = parseArgs(argLine);
  const models = modelLine
    .split(/[,，\s]+/)
    .map((m) => m.trim())
    .filter(Boolean);

  const usePreset = (p: (typeof ACP_PRESETS)[number]) => {
    setName(p.name);
    setCommand(p.command);
    setArgLine(formatArgs(p.args));
    setTest(null);
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await hub("testAcpAgent", { name, command, args });
      setTest(r);
      if (r.ok && r.models.length && !models.length) setModelLine(r.models.join(", "));
      if (r.ok && !name.trim() && r.agentName) setName(r.agentName);
    } catch {
      /* 已弹 toast */
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const v = await hub("saveAcpAgent", { id: editing?.id, name, command, args, models });
      toast(`已保存「${v.label}」，拉人时就能选它了`, "info");
      onClose();
    } catch {
      /* 已弹 toast */
    } finally {
      setSaving(false);
    }
  };

  const problem = !command.trim() ? "填启动命令" : test && test.ok && !test.httpMcp ? "它不支持 HTTP MCP，接不上群聊工具" : null;

  return (
    <Modal
      wide
      className="acp-modal"
      title={editing ? `编辑智能体：${editing.label}` : "添加 ACP 智能体"}
      subtitle="任何支持 Agent Client Protocol（ACP）的命令行工具都能当群成员：Gemini CLI、Qwen Code、OpenCode、Goose 等。应用用你填的命令在本机启动它，和它的会话、权限请求、工具调用都走 ACP。"
      onClose={onClose}
      footer={
        <>
          <span className={cx("hint grow", problem && test && "foot-err")}>{problem ?? "保存前建议先「测试启动」"}</span>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!command.trim() || saving || (!!test?.ok && !test.httpMcp)} onClick={() => void save()}>
            {saving ? "保存中…" : editing ? "保存" : "添加"}
          </button>
        </>
      }
    >
      {!editing && (
        <div className="field">
          <span>常见写法（以各工具自己的文档为准，需要先装好并登录）</span>
          <div className="acp-presets">
            {ACP_PRESETS.map((p) => (
              <button key={p.name} className="btn xs" onClick={() => usePreset(p)}>
                {p.name}
                <code>
                  {p.command} {formatArgs(p.args)}
                </code>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="api-grid">
        <label className="field">
          <span>名字</span>
          <input value={name} placeholder="比如 Gemini CLI" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>启动命令</span>
          <input
            className="mono"
            value={command}
            spellCheck={false}
            placeholder="gemini、opencode，或完整路径"
            onChange={(e) => {
              setCommand(e.target.value);
              setTest(null);
            }}
          />
        </label>
        <label className="field full">
          <span>参数</span>
          <input
            className="mono"
            value={argLine}
            spellCheck={false}
            placeholder="--experimental-acp"
            onChange={(e) => {
              setArgLine(e.target.value);
              setTest(null);
            }}
          />
          <em className="hint">空格分隔，带空格的参数用引号包起来。不支持在这里写环境变量或 Key：要 Key 的工具请先在它自己那里登录，或设好系统环境变量。</em>
        </label>
        <label className="field full">
          <span>模型（可选）</span>
          <input className="mono" value={modelLine} spellCheck={false} placeholder="留空就只用它自己的默认模型；测试启动能读到的话会自动填上" onChange={(e) => setModelLine(e.target.value)} />
          <em className="hint">逗号分隔。拉人时总会多一个「它自己的默认模型」。</em>
        </label>
      </div>

      <div className="acp-test">
        <button className="btn" disabled={!command.trim() || testing} onClick={() => void runTest()} title="启动它、握手、开一个空会话读能力，然后关掉；不发提示，不花额度">
          {testing ? <ISpinner size={14} /> : <IPlay size={14} />}
          {testing ? "启动中…" : "测试启动"}
        </button>
        <span className="hint">只握手、读能力，不发任何提示，不花模型额度。</span>
      </div>
      {test && <TestResult r={test} />}
    </Modal>
  );
}

function TestResult({ r }: { r: AcpTestResult }) {
  if (!r.ok) {
    return (
      <div className="acp-result bad">
        <b>没启动起来</b>（{(r.ms / 1000).toFixed(1)} 秒）
        <p className="mono">{r.error}</p>
        <p className="hint">检查命令能不能在终端里直接跑起来、参数是不是它的 ACP 模式（不同版本可能叫 --acp 或 --experimental-acp）。</p>
      </div>
    );
  }
  return (
    <div className={cx("acp-result", r.httpMcp ? "good" : "bad")}>
      <div className="acp-result-head">
        <b>{r.agentName ?? "握手成功"}</b>
        {r.agentVersion && <span className="mono">v{r.agentVersion}</span>}
        <span className="hint">ACP 协议 {r.protocolVersion} · {(r.ms / 1000).toFixed(1)} 秒</span>
      </div>
      <div className="acp-caps">
        <Badge tone={r.httpMcp ? "ok" : "bad"}>{r.httpMcp ? "能接群聊工具" : "接不上群聊工具"}</Badge>
        <Badge tone={r.resume ? "ok" : "mute"}>{r.resume ? "能接着上次的会话" : "每次重启是新会话"}</Badge>
        <Badge tone={r.systemPrompt ? "ok" : "mute"}>{r.systemPrompt ? "支持系统提示" : "群规则放进第一轮提示"}</Badge>
      </div>
      {!r.httpMcp && <p>它不支持 HTTP 方式的 MCP。成员发言、派活、审批都靠群聊 MCP，所以暂时不能把它拉进群。</p>}
      {r.needsAuth?.length ? <p>它需要先登录（{r.needsAuth.join("、")}）：请先在终端里运行一次它并登录。</p> : null}
      {r.models.length > 0 && <p className="hint">读到 {r.models.length} 个模型：{r.models.join("、")}</p>}
      {r.modes.length > 0 && <p className="hint">会话模式：{r.modes.join("、")}。只读和命令审批成员用「每次都问」的模式，写工作区成员用「自动接受编辑」的模式；不会选跳过审批的模式。</p>}
    </div>
  );
}

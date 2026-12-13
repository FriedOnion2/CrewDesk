// 加或改一个自定义 ACP 智能体：填启动命令 → 测试启动（只握手，不花额度）→ 保存。
import { useState } from "react";
import { ACP_PRESETS, formatArgs, parseArgs, type AcpTestResult } from "../../../../shared/acp-agents.js";
import type { ProviderView } from "../../../../shared/types.js";
import { hub, toast } from "../../actions";
import { cx } from "../../util";
import { Badge, Modal } from "../common";
import { IPlay, ISpinner } from "../icons";
import { plural, tr } from "../../../../shared/i18n.js";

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
      toast(tr(`已保存「${v.label}」，拉人时就能选它了`, `Saved "${v.label}"; you can pick it when adding members`), "info");
      onClose();
    } catch {
      /* 已弹 toast */
    } finally {
      setSaving(false);
    }
  };

  const problem = !command.trim()
    ? tr("填启动命令", "Enter a launch command")
    : test && test.ok && !test.httpMcp
      ? tr("它不支持 HTTP MCP，接不上群聊工具", "It doesn't support HTTP MCP, so it can't connect to the group chat tools")
      : null;

  return (
    <Modal
      wide
      className="acp-modal"
      title={editing ? tr(`编辑智能体：${editing.label}`, `Edit agent: ${editing.label}`) : tr("添加 ACP 智能体", "Add ACP agent")}
      subtitle={tr(
        "任何支持 Agent Client Protocol（ACP）的命令行工具都能当群成员：Gemini CLI、Qwen Code、OpenCode、Goose 等。应用用你填的命令在本机启动它，和它的会话、权限请求、工具调用都走 ACP。",
        "Any command-line tool that supports the Agent Client Protocol (ACP) can be a group member: Gemini CLI, Qwen Code, OpenCode, Goose and more. The app launches it on this machine with the command you enter; sessions, permission requests and tool calls all go over ACP.",
      )}
      onClose={onClose}
      footer={
        <>
          <span className={cx("hint grow", problem && test && "foot-err")}>{problem ?? tr("保存前建议先「测试启动」", "Try \"Test launch\" before saving")}</span>
          <button className="btn" onClick={onClose}>
            {tr("取消", "Cancel")}
          </button>
          <button className="btn primary" disabled={!command.trim() || saving || (!!test?.ok && !test.httpMcp)} onClick={() => void save()}>
            {saving ? tr("保存中…", "Saving…") : editing ? tr("保存", "Save") : tr("添加", "Add")}
          </button>
        </>
      }
    >
      {!editing && (
        <div className="field">
          <span>{tr("常见写法（以各工具自己的文档为准，需要先装好并登录）", "Common setups (check each tool's own docs; install and sign in first)")}</span>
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
          <span>{tr("名字", "Name")}</span>
          <input value={name} placeholder={tr("比如 Gemini CLI", "e.g. Gemini CLI")} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>{tr("启动命令", "Launch command")}</span>
          <input
            className="mono"
            value={command}
            spellCheck={false}
            placeholder={tr("gemini、opencode，或完整路径", "gemini, opencode, or a full path")}
            onChange={(e) => {
              setCommand(e.target.value);
              setTest(null);
            }}
          />
        </label>
        <label className="field full">
          <span>{tr("参数", "Arguments")}</span>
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
          <em className="hint">
            {tr(
              "空格分隔，带空格的参数用引号包起来。不支持在这里写环境变量或 Key：要 Key 的工具请先在它自己那里登录，或设好系统环境变量。",
              "Space-separated; quote arguments that contain spaces. Environment variables and keys can't go here: for tools that need a key, sign in through the tool itself first, or set a system environment variable.",
            )}
          </em>
        </label>
        <label className="field full">
          <span>{tr("模型（可选）", "Models (optional)")}</span>
          <input className="mono" value={modelLine} spellCheck={false} placeholder={tr("留空就只用它自己的默认模型；测试启动能读到的话会自动填上", "Leave empty to use only its own default model; filled in automatically if the test launch can read them")} onChange={(e) => setModelLine(e.target.value)} />
          <em className="hint">{tr("逗号分隔。拉人时总会多一个「它自己的默认模型」。", "Comma-separated. When adding a member there's always an extra \"its own default model\" option.")}</em>
        </label>
      </div>

      <div className="acp-test">
        <button className="btn" disabled={!command.trim() || testing} onClick={() => void runTest()} title={tr("启动它、握手、开一个空会话读能力，然后关掉；不发提示，不花额度", "Launches it, handshakes, opens an empty session to read its capabilities, then shuts it down; sends no prompt and uses no quota")}>
          {testing ? <ISpinner size={14} /> : <IPlay size={14} />}
          {testing ? tr("启动中…", "Launching…") : tr("测试启动", "Test launch")}
        </button>
        <span className="hint">{tr("只握手、读能力，不发任何提示，不花模型额度。", "Handshake and capability check only; no prompt is sent and no model quota is used.")}</span>
      </div>
      {test && <TestResult r={test} />}
    </Modal>
  );
}

function TestResult({ r }: { r: AcpTestResult }) {
  if (!r.ok) {
    return (
      <div className="acp-result bad">
        <b>{tr("没启动起来", "Failed to launch")}</b>
        {tr(`（${(r.ms / 1000).toFixed(1)} 秒）`, ` (${(r.ms / 1000).toFixed(1)}s)`)}
        <p className="mono">{r.error}</p>
        <p className="hint">
          {tr(
            "检查命令能不能在终端里直接跑起来、参数是不是它的 ACP 模式（不同版本可能叫 --acp 或 --experimental-acp）。",
            "Check that the command runs directly in a terminal and that the arguments select its ACP mode (depending on the version it may be --acp or --experimental-acp).",
          )}
        </p>
      </div>
    );
  }
  return (
    <div className={cx("acp-result", r.httpMcp ? "good" : "bad")}>
      <div className="acp-result-head">
        <b>{r.agentName ?? tr("握手成功", "Handshake succeeded")}</b>
        {r.agentVersion && <span className="mono">v{r.agentVersion}</span>}
        <span className="hint">
          {tr(`ACP 协议 ${r.protocolVersion} · ${(r.ms / 1000).toFixed(1)} 秒`, `ACP protocol ${r.protocolVersion} · ${(r.ms / 1000).toFixed(1)}s`)}
        </span>
      </div>
      <div className="acp-caps">
        <Badge tone={r.httpMcp ? "ok" : "bad"}>{r.httpMcp ? tr("能接群聊工具", "Can use group chat tools") : tr("接不上群聊工具", "Can't use group chat tools")}</Badge>
        <Badge tone={r.resume ? "ok" : "mute"}>{r.resume ? tr("能接着上次的会话", "Can resume the last session") : tr("每次重启是新会话", "New session on every restart")}</Badge>
        <Badge tone={r.systemPrompt ? "ok" : "mute"}>{r.systemPrompt ? tr("支持系统提示", "Supports system prompts") : tr("群规则放进第一轮提示", "Group rules go in the first prompt")}</Badge>
      </div>
      {!r.httpMcp && (
        <p>
          {tr(
            "它不支持 HTTP 方式的 MCP。成员发言、派活、审批都靠群聊 MCP，所以暂时不能把它拉进群。",
            "It doesn't support MCP over HTTP. Posting, assignments and approvals all go through the group chat MCP, so it can't join a group for now.",
          )}
        </p>
      )}
      {r.needsAuth?.length ? (
        <p>
          {tr(
            `它需要先登录（${r.needsAuth.join("、")}）：请先在终端里运行一次它并登录。`,
            `It needs you to sign in first (${r.needsAuth.join(", ")}): run it once in a terminal and sign in.`,
          )}
        </p>
      ) : null}
      {r.models.length > 0 && (
        <p className="hint">
          {tr(`读到 ${r.models.length} 个模型：${r.models.join("、")}`, `Found ${plural(r.models.length, "model")}: ${r.models.join(", ")}`)}
        </p>
      )}
      {r.modes.length > 0 && (
        <p className="hint">
          {tr(
            `会话模式：${r.modes.join("、")}。只读和命令审批成员用「每次都问」的模式，写工作区成员用「自动接受编辑」的模式；不会选跳过审批的模式。`,
            `Session modes: ${r.modes.join(", ")}. Read-only and command-approval members use the "always ask" mode, workspace-write members use the "auto-accept edits" mode; modes that skip approval are never chosen.`,
          )}
        </p>
      )}
    </div>
  );
}

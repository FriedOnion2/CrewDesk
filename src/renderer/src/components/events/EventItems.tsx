import { useState, type ReactNode } from "react";
import type { GroupEvent, MessagePayload, SystemPayload, TaskUpdatePayload, ToolCallPayload, WorklogPayload } from "../../../../shared/types.js";
import { cx, fmtFull, fmtHM, prettyCommand, prettyPath, TASK_STATUS_LABEL } from "../../util";
import { Badge } from "../common";
import { IAlert, ICheck, IChevronRight, IEdit, IErrorCircle, IFile, IGlobe, IInfo, ISearch, ISpinner, ISubagent, ITerminal, IThought, ITool, IX } from "../icons";
import { AttachmentList } from "../Attachments";
import { Markdown } from "../Markdown";
import { TaskStatusIcon, whoOf, type EvCtx } from "./shared";

// ---------- 消息 ----------
export function MessageBody({ ev, ctx }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as MessagePayload;
  return (
    <>
      {p.text && <Markdown text={p.text} names={ctx.names} />}
      {p.attachments && <AttachmentList items={p.attachments} />}
      {(p.fallback || p.steered) && (
        <div className="msg-tags">
          {p.fallback && (
            <Badge tone="mute" title="这一轮成员没有调用 post_message，Hub 用它的最终回答代发">
              代发
            </Badge>
          )}
          {p.steered && (
            <Badge tone="accent" title="成员干活时插的话：已直接塞进它正在跑的这一轮">
              插话
            </Badge>
          )}
        </div>
      )}
    </>
  );
}

/** 正在打字：流式文字 + 光标 */
export function StreamingBody({ text, ctx }: { text: string; ctx: EvCtx }) {
  return (
    <div className="streaming">
      {text ? <Markdown text={text} names={ctx.names} streaming /> : <span className="typing-dots" aria-label="正在输入"><i /><i /><i /></span>}
    </div>
  );
}

// ---------- 过程：工作日志与工具调用 ----------
const SUB_TOOL = "子代理·";
const SUB_LOG = /^子代理[：:]\s*/;

function isSub(ev: GroupEvent): boolean {
  if (ev.kind === "tool_call") return (ev.payload as ToolCallPayload).name.startsWith(SUB_TOOL);
  return SUB_LOG.test((ev.payload as WorklogPayload).text);
}

function toolName(p: ToolCallPayload): string {
  const n = p.name.startsWith(SUB_TOOL) ? p.name.slice(SUB_TOOL.length) : p.name;
  return n.replace(/^mcp__[^_]+__/, "");
}

function ToolIcon({ name }: { name: string }) {
  const n = name.toLowerCase();
  if (/shell|bash|exec|command|terminal|run|powershell/.test(n)) return <ITerminal />;
  if (/grep|search|glob|find|^ls$|list/.test(n)) return <ISearch />;
  if (/write|edit|patch|apply|create|replace|multiedit/.test(n)) return <IEdit />;
  if (/read|view|open|cat/.test(n)) return <IFile />;
  if (/web|fetch|http|browse|url/.test(n)) return <IGlobe />;
  if (/task|agent/.test(n)) return <ISubagent />;
  return <ITool />;
}

/** 工具参数里最有代表性的那一项 */
function inputSummary(input: unknown): string {
  if (input == null) return "";
  if (typeof input === "string") return input;
  if (typeof input !== "object") return String(input);
  // 各家键名大小写不一（agy 用 Path、AbsolutePath），统一按小写找
  const o = Object.fromEntries(Object.entries(input as Record<string, unknown>).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of ["command", "cmd", "commandline", "file_path", "path", "absolutepath", "targetfile", "pattern", "query", "url", "description", "prompt", "skill"]) {
    const v = o[k];
    const isCmd = k === "command" || k === "cmd" || k === "commandline";
    if (typeof v === "string" && v.trim()) return isCmd ? prettyCommand(v) : prettyPath(v);
    if (Array.isArray(v) && v.length) return isCmd ? prettyCommand(v.join(" ")) : v.join(" ");
  }
  try {
    return JSON.stringify(input);
  } catch {
    return "";
  }
}

function clip(s: string, n: number) {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

function StepStatus({ p }: { p: ToolCallPayload }) {
  if (p.ok === undefined) return <span className="step-st run"><ISpinner size={14} /></span>;
  return p.ok ? (
    <span className="step-st ok" title="成功">
      <ICheck size={14} />
    </span>
  ) : (
    <span className="step-st bad" title="失败">
      <IX size={14} />
    </span>
  );
}

function ToolStep({ ev }: { ev: GroupEvent }) {
  const p = ev.payload as ToolCallPayload;
  const [open, setOpen] = useState(false);
  const name = toolName(p);
  const arg = inputSummary(p.input);
  let full = "";
  try {
    full = typeof p.input === "string" ? p.input : JSON.stringify(p.input, null, 2);
  } catch {
    full = String(p.input);
  }
  return (
    <li className={cx("step tool", p.ok === false && "failed", open && "open")}>
      <span className="step-time" title={fmtFull(ev.createdAt)}>
        {fmtHM(ev.createdAt)}
      </span>
      <span className="step-ico">
        <ToolIcon name={name} />
      </span>
      <div className="step-main">
        <button className="step-line" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="查看参数">
          <span className="step-name">{name}</span>
          {arg && <span className="step-arg">{clip(arg, 120)}</span>}
          {p.summary && <span className="step-sum">→ {clip(p.summary, 80)}</span>}
        </button>
        {open && <pre className="step-input">{full}</pre>}
      </div>
      <StepStatus p={p} />
    </li>
  );
}

function LogStep({ ev }: { ev: GroupEvent }) {
  const text = (ev.payload as WorklogPayload).text.replace(SUB_LOG, "");
  const [open, setOpen] = useState(false);
  const long = text.length > 240 || text.split("\n").length > 4;
  return (
    <li className="step log">
      <span className="step-time" title={fmtFull(ev.createdAt)}>
        {fmtHM(ev.createdAt)}
      </span>
      <span className="step-ico">
        <IThought />
      </span>
      <div className="step-main">
        <div className={cx("step-text", long && !open && "clamp")}>{text}</div>
        {long && (
          <button className="link-btn tiny" onClick={() => setOpen((o) => !o)}>
            {open ? "收起" : "展开全文"}
          </button>
        )}
      </div>
      <span className="step-st" />
    </li>
  );
}

function Steps({ events }: { events: GroupEvent[] }) {
  // 连续的子代理步骤收进一个嵌套块
  const out: ReactNode[] = [];
  let i = 0;
  while (i < events.length) {
    const ev = events[i]!;
    if (isSub(ev)) {
      const run: GroupEvent[] = [];
      while (i < events.length && isSub(events[i]!)) run.push(events[i++]!);
      out.push(
        <li key={`sub-${run[0]!.id}`} className="step-sub">
          <div className="sub-head">
            <ISubagent />
            子代理 · {run.length} 步
          </div>
          <ul className="steps">{run.map((e) => (e.kind === "tool_call" ? <ToolStep key={e.id} ev={e} /> : <LogStep key={e.id} ev={e} />))}</ul>
        </li>,
      );
      continue;
    }
    out.push(ev.kind === "tool_call" ? <ToolStep key={ev.id} ev={ev} /> : <LogStep key={ev.id} ev={ev} />);
    i++;
  }
  return <ul className="steps">{out}</ul>;
}

/** 一位成员一轮里的工作日志和工具调用，折叠成一条「过程」 */
export function ActivityStrip({ events, live }: { events: GroupEvent[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = events.filter((e) => e.kind === "tool_call");
  const failed = tools.filter((e) => (e.payload as ToolCallPayload).ok === false).length;
  const running = live && tools.some((e) => (e.payload as ToolCallPayload).ok === undefined);
  const subs = events.filter(isSub).length;
  const counts = new Map<string, number>();
  for (const t of tools) {
    const n = toolName(t.payload as ToolCallPayload);
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const lastEv = events[events.length - 1]!;
  const lastText =
    lastEv.kind === "worklog"
      ? (lastEv.payload as WorklogPayload).text.replace(SUB_LOG, "")
      : `${toolName(lastEv.payload as ToolCallPayload)} ${inputSummary((lastEv.payload as ToolCallPayload).input)}`;
  return (
    <div className={cx("act", open && "open", running && "running")}>
      <button className="act-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={cx("act-ico", failed > 0 && "bad", running && "run")}>{running ? <ISpinner size={14} /> : failed > 0 ? <IAlert size={14} /> : <ICheck size={14} />}</span>
        <span className="act-count">{running ? "进行中" : "过程"} · {events.length} 步</span>
        {top.length > 0 && (
          <span className="act-tools">
            {top.slice(0, 3).map(([n, c]) => (
              <span key={n} className="act-tool">
                {n}
                {c > 1 && <em>×{c}</em>}
              </span>
            ))}
            {top.length > 3 && <span className="act-more">等 {top.length} 种</span>}
          </span>
        )}
        {subs > 0 && (
          <span className="act-sub">
            <ISubagent size={12} />
            子代理 {subs}
          </span>
        )}
        {failed > 0 && <span className="act-fail">{failed} 失败</span>}
        {!open && <span className="act-last">{clip(lastText, 90)}</span>}
        <span className="act-chev">
          <IChevronRight size={14} />
        </span>
      </button>
      {open && <Steps events={events} />}
    </div>
  );
}

// ---------- 安静的行：任务更新、系统消息 ----------
export function TaskUpdateLine({ ev, ctx }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as TaskUpdatePayload;
  const task = ctx.tasks.find((t) => t.id === p.taskId);
  const who = whoOf(ev.memberId, ctx).name;
  return (
    <div className="quiet task-line">
      <span className="quiet-ico">
        <TaskStatusIcon status={p.status} />
      </span>
      <div className="quiet-text">
        <span className="quiet-who">{who}</span> 把
        <span className="task-chip">
          <span className="task-code">{task?.code ?? "任务"}</span>
          {task?.title ?? p.taskId}
        </span>
        标为 <span className={cx("tstatus", `ts-${p.status}`)}>{TASK_STATUS_LABEL[p.status] ?? p.status}</span>
        {p.note && <span className="quiet-note"> · {p.note}</span>}
      </div>
      <time className="quiet-time" title={fmtFull(ev.createdAt)}>
        {fmtHM(ev.createdAt)}
      </time>
    </div>
  );
}

export function SystemLine({ ev }: { ev: GroupEvent }) {
  const p = ev.payload as SystemPayload;
  const level = p.level ?? "info";
  return (
    <div className={cx("quiet sys", level)} role={level === "error" ? "alert" : undefined}>
      <span className="quiet-ico">{level === "error" ? <IErrorCircle size={14} /> : level === "warn" ? <IAlert size={14} /> : <IInfo size={14} />}</span>
      <div className="quiet-text pre-line">{p.text}</div>
      <time className="quiet-time" title={fmtFull(ev.createdAt)}>
        {fmtHM(ev.createdAt)}
      </time>
    </div>
  );
}

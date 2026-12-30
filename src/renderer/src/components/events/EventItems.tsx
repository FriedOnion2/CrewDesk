import { plural, tr } from "../../../../shared/i18n.js";
import { useState, type ReactNode } from "react";
import type { DeliveryState, GroupEvent, MessagePayload, StreamView, SystemPayload, TaskUpdatePayload, ToolCallPayload, WorklogPayload } from "../../../../shared/types.js";
import { cx, fmtFull, fmtHM, prettyCommand, prettyPath, TASK_STATUS_LABEL } from "../../util";
import { Badge } from "../common";
import { IAlert, ICheck, IChevronRight, IEdit, IErrorCircle, IFile, IGlobe, IInfo, ISearch, ISpinner, ISubagent, ITerminal, IThought, ITool, IX } from "../icons";
import { AttachmentList } from "../Attachments";
import { FileLinkScope } from "../FileLinks";
import { Markdown } from "../Markdown";
import { EvRefLink } from "../EvRef";
import { insertIntoComposer } from "../FilesPanel";
import { AskReply } from "../AskReply";
import { fire } from "../../actions";
import { TaskStatusIcon, whoOf, type EvCtx } from "./shared";

// ---------- 消息 ----------
export function MessageBody({ ev, ctx }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as MessagePayload;
  if (p.recalledAt) {
    return (
      <div className="recalled">
        {tr("你撤回了一条消息", "You recalled a message")}
        {p.text && (
          <button type="button" className="link-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => insertIntoComposer(p.text)} title={tr("把原文放回输入框", "Put the original text back in the message box")}>
            {tr("重新编辑", "Edit again")}
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      {p.text && (
        <FileLinkScope groupId={ctx.groupId} memberId={ev.memberId}>
          <Markdown text={p.text} names={ctx.names} />
        </FileLinkScope>
      )}
      {p.attachments && <AttachmentList items={p.attachments} groupId={ctx.groupId} />}
      {p.toUser && (!!p.options?.length || !!p.userReply) && <AskReply eventId={ev.id} options={p.options} answered={p.userReply} />}
      {p.delivery && Object.keys(p.delivery).length > 0 && <Receipts delivery={p.delivery} ctx={ctx} />}
      {(p.fallback || p.steered || p.appendTo || p.toUser || !!p.cc?.length) && (
        <div className="msg-tags">
          {p.toUser && (
            <Badge tone={p.userAckAt ? "mute" : "warn"} title={p.userAckAt ? tr("成员 @了你，你已经看过了", "A member @'d you; you've seen it") : tr("成员 @了你：已放进「等你处理」。在这个话题里回话或点「知道了」就算处理了", "A member @'d you: it's in \"Needs you\". Reply in this topic or click \"Got it\" to clear it")}>
              {tr("@你", "@you")}{p.userAckAt ? tr(" · 已看", " · seen") : ""}
            </Badge>
          )}
          {p.appendTo && (
            <Badge tone="mute" title={tr(`给你之前发的 #${p.appendTo} 追加的补充`, `Added to your earlier message #${p.appendTo}`)}>
              {tr("追加", "Added to")} <EvRefLink id={p.appendTo} />
            </Badge>
          )}
          {p.fallback && (
            <Badge tone="mute" title={tr("这一轮成员没有调用 post_message，Hub 用它的最终回答代发", "The member didn't call post_message this turn, so the Hub posted its final answer for it")}>
              {tr("代发", "Auto-posted")}
            </Badge>
          )}
          {!!p.cc?.length && (
            <Badge tone="mute" title={tr("知会：让这些成员知道但没叫醒，它们下次醒来会在增量里看到", "cc: these members are informed but not woken; they'll see it in their digest next time they wake")}>
              {tr("知会", "cc")} {p.cc.join(tr("、", ", "))}
            </Badge>
          )}
          {p.steered && (
            <Badge tone="accent" title={tr("成员干活时插的话：已直接塞进它正在跑的这一轮", "Steering message sent while the member was working: delivered straight into its current turn")}>
              {tr("插话", "Steer")}
            </Badge>
          )}
        </div>
      )}
    </>
  );
}

const DELIVERY_LABEL: Record<DeliveryState, string> = {
  queued: tr("排队中", "queued"),
  working: tr("处理中", "working"),
  replied: tr("已回复", "replied"),
  done: tr("已处理", "done"),
  failed: tr("没跑完", "didn't finish"),
  suppressed: tr("没叫醒", "not woken"),
  deferred: tr("稍后补叫", "re-wake later"),
  cancelled: tr("已取消", "cancelled"),
};
const DELIVERY_HINT: Record<DeliveryState, string> = {
  queued: tr("已经叫醒，在它的队列里等着", "Woken; waiting in its queue"),
  working: tr("这条消息已经在它这一轮的提示里，正在处理", "This message is in its current turn's prompt and being worked on"),
  replied: tr("处理完了，并在群里回了话", "Done, and replied in the group"),
  done: tr("处理完了，但没在群里公开回话（比如只改了文件或只更新了任务）", "Done, but didn't reply in the group (e.g. it only changed files or updated a task)"),
  failed: tr("那一轮出错或被打断了，看群里的系统提示；可以再 @ 它一次", "That turn errored or was interrupted; see the system notice in the group. You can @ it again"),
  suppressed: tr("AI 互相 @ 的跳数用完了，没有叫醒；它下次醒来会看到", "The hop limit for AI-to-AI @s was used up, so it wasn't woken; it'll see this next time it wakes"),
  deferred: tr("AI 互相 @ 的跳数用完了，先不叫醒；等这条消息链安静一会儿会补叫它一次", "The hop limit for AI-to-AI @s was used up, so it isn't woken yet; it'll be re-woken once after this chain goes quiet"),
  cancelled: tr("你取消了这次唤醒，或急停清掉了排队；它下次醒来仍会在记录里看到这条消息", "You cancelled this wake, or an emergency stop cleared the queue; it will still see this message in the history next time it wakes"),
};

/** 送达回执：@ 到的每个成员现在到哪一步 */
function Receipts({ delivery, ctx }: { delivery: Record<string, DeliveryState>; ctx: EvCtx }) {
  const rows = Object.entries(delivery)
    .map(([id, s]) => ({ id, s, name: ctx.members.find((m) => m.id === id)?.name }))
    .filter((r): r is { id: string; s: DeliveryState; name: string } => !!r.name);
  if (!rows.length) return null;
  return (
    <div className="receipts" aria-label={tr("送达状态", "Delivery status")}>
      {rows.map((r) => (
        <span key={r.id} className={cx("receipt", `r-${r.s}`)} title={tr(`${r.name}：${DELIVERY_HINT[r.s]}`, `${r.name}: ${DELIVERY_HINT[r.s]}`)}>
          {r.s === "working" ? <ISpinner size={11} /> : r.s === "replied" || r.s === "done" ? <ICheck size={11} /> : r.s === "failed" ? <IX size={11} /> : <i className="receipt-dot" />}
          {r.name} {DELIVERY_LABEL[r.s]}
        </span>
      ))}
    </div>
  );
}

/** 打字气泡头上的状态：在写群消息 / 在想 / 在输入 */
export function typingLabel(v: StreamView): string {
  if (v.mode === "post") return tr("正在写群消息", "Writing a group message");
  if (!v.text && v.thinking) return tr("正在想", "Thinking");
  return tr("正在输入", "Typing");
}

/** 只留最后几十个字：思考和过程话只是让你看到它在干什么，完整内容结束后在工作日志里 */
const lastBit = (s: string, n: number) => (s.length > n ? "…" + s.slice(-n).replace(/^…/, "") : s);

/**
 * 正在打字。正文是会发进群的内容（正在写的群消息，或者可能被代发的这段回答）；
 * 过程话和思考是灰色小字，不会发进群，结束后收进工作日志。
 */
export function StreamingBody({ view, ctx }: { view: StreamView; ctx: EvCtx }) {
  return (
    <div className="streaming">
      {view.thinking && (
        <div className="stream-aside think" title={tr("正在想的内容，想完后记在工作日志里", "What it's thinking; saved to the work log when done")}>
          <IThought size={12} />
          <span>{lastBit(view.thinking, 160)}</span>
        </div>
      )}
      {view.process && (
        <div className="stream-aside" title={view.mode === "post" ? tr("写这条群消息之前说的话，不会发到群里", "What it said before writing this group message; not posted to the group") : tr("过程话，不会发到群里", "Running commentary; not posted to the group")}>
          <span className="stream-aside-label">{tr("过程", "Process")}</span>
          <span>{lastBit(view.process, 160)}</span>
        </div>
      )}
      {view.text ? (
        <Markdown text={view.text} names={ctx.names} streaming />
      ) : (
        <span className="typing-dots" aria-label={typingLabel(view)}>
          <i />
          <i />
          <i />
        </span>
      )}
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
    <span className="step-st ok" title={tr("成功", "Succeeded")}>
      <ICheck size={14} />
    </span>
  ) : (
    <span className="step-st bad" title={tr("失败", "Failed")}>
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
        <button className="step-line" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={tr("查看参数", "Show arguments")}>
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
            {open ? tr("收起", "Show less") : tr("展开全文", "Show all")}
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
            {tr(`子代理 · ${run.length} 步`, `Subagent · ${plural(run.length, "step")}`)}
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
        <span className="act-count">{running ? tr("进行中", "In progress") : tr("过程", "Process")} · {tr(`${events.length} 步`, plural(events.length, "step"))}</span>
        {top.length > 0 && (
          <span className="act-tools">
            {top.slice(0, 3).map(([n, c]) => (
              <span key={n} className="act-tool">
                {n}
                {c > 1 && <em>×{c}</em>}
              </span>
            ))}
            {top.length > 3 && <span className="act-more">{tr(`等 ${top.length} 种`, `${top.length} kinds`)}</span>}
          </span>
        )}
        {subs > 0 && (
          <span className="act-sub">
            <ISubagent size={12} />
            {tr("子代理", "Subagent")} {subs}
          </span>
        )}
        {failed > 0 && <span className="act-fail">{tr(`${failed} 失败`, `${failed} failed`)}</span>}
        {!open && <span className="act-last">{clip(lastText, 90)}</span>}
        <span className="act-chev">
          <IChevronRight size={14} />
        </span>
      </button>
      {open && <Steps events={events} />}
    </div>
  );
}

/** 挂在发言下面的收尾备注：这一轮发过言后，最后的回答没发到群里，多半是把发过的话复述一遍 */
export function TailNotes({ events }: { events: GroupEvent[] }) {
  const [open, setOpen] = useState(false);
  const texts = events.map((e) => (e.payload as WorklogPayload).text);
  return (
    <div className={cx("tail-note", open && "open")}>
      <button
        className="tail-note-head"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={tr("这一轮发过言以后，最后的回答没有发到群里（一般是复述），收在这里备查", "After posting this turn, the member's final answer wasn't sent to the group (usually a recap); it's kept here for reference")}
      >
        <span>{tr("收尾备注（未发到群里）", "Closing note (not posted to the group)")}</span>
        {!open && <span className="tail-note-last">{clip(texts[texts.length - 1]!, 60)}</span>}
        <span className="act-chev">
          <IChevronRight size={12} />
        </span>
      </button>
      {open &&
        texts.map((t, i) => (
          <div key={events[i]!.id} className="tail-note-text">
            {t}
          </div>
        ))}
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
        <span className="quiet-who">{who}</span> {tr("把", "marked ")}
        <span className="task-chip">
          <span className="task-code">{task?.code ?? tr("任务", "Task")}</span>
          {task?.title ?? p.taskId}
        </span>
        {tr("标为", " as")} <span className={cx("tstatus", `ts-${p.status}`)}>{TASK_STATUS_LABEL[p.status] ?? p.status}</span>
        {p.note && <span className="quiet-note"> · {p.note}</span>}
      </div>
      <time className="quiet-time" title={`#${ev.id} · ${fmtFull(ev.createdAt)}`}>
        {fmtHM(ev.createdAt)}
      </time>
    </div>
  );
}

export function SystemLine({ ev }: { ev: GroupEvent }) {
  const p = ev.payload as SystemPayload;
  const level = p.level ?? "info";
  // 跳数用完没叫醒的 @：还有人没叫过就给「现在叫醒」
  const waiting = p.wake ? p.wake.memberIds.filter((id) => !p.wake!.done?.includes(id)) : [];
  return (
    <div className={cx("quiet sys", level)} role={level === "error" ? "alert" : undefined}>
      <span className="quiet-ico">{level === "error" ? <IErrorCircle size={14} /> : level === "warn" ? <IAlert size={14} /> : <IInfo size={14} />}</span>
      <div className="quiet-text pre-line">
        {p.text}
        {p.attachments?.length ? <AttachmentList items={p.attachments} groupId={ev.groupId} /> : null}
        {waiting.length > 0 && (
          <button className="btn xs sys-act" onClick={() => fire("wakeNow", ev.groupId, ev.id)} title={tr("不等了，现在就叫醒它们回应这条 @", "Don't wait; wake them now to answer this @mention")}>
            {tr("现在叫醒", "Wake now")}
          </button>
        )}
      </div>
      <time className="quiet-time" title={`#${ev.id} · ${fmtFull(ev.createdAt)}`}>
        {fmtHM(ev.createdAt)}
      </time>
    </div>
  );
}

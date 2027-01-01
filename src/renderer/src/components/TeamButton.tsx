import { ProjectGraph } from "./ProjectGraph";
import { SkillCenter } from "./SkillCenter";
import {MemoryEngine} from "./MemoryEngine";
import { ContextLimit } from "./ContextLimit";
import { specPreview } from "../../../shared/spec.js";
import { topicLabel } from "../util.js";
import { useEffect, useState } from "react";
import { locale, plural, tr } from "../../../shared/i18n.js";
import { WORK_TIME_ZONES, validTimeZone } from "../../../shared/time.js";
import { DEFAULT_AUTO_FRESH_AT, DEFAULT_AUTO_FRESH_TOKENS, DEFAULT_CODEX_CONTEXT_CAP, DEFAULT_USER_MESSAGE_CAP, specLimits, type Group, type GroupSnapshot, type PromptReceipt, type TeamNote, type UsageBucket, type UsageReport } from "../../../shared/types.js";
import { NOTE_KINDS, PRIORITIES, coreRules, noteKindLabel, REASONS } from "../../../shared/team.js";
import { confirmDialog, fire, hub, jumpToRef } from "../actions";
import { useApp } from "../store";
import { fmtTokens, memberName } from "../util";
import { Modal } from "./common";
import { IUsers } from "./icons";

function UsageTable({ rows, keepOrder }: { rows: [string, UsageBucket][]; keepOrder?: boolean }) {
  if (!rows.length) return <p className="hint">{tr("暂无记录。完成一轮后自动更新。", "No records yet. Updates after each turn.")}</p>;
  const heads = [tr("名称", "Name"), tr("轮次", "Turns"), tr("输入", "Input"), tr("输出", "Output"), tr("缓存读取", "Cache read"), tr("提示字数", "Prompt chars")];
  return <table className="team-table">
    <thead><tr>{heads.map((v) => <th key={v}>{v}</th>)}</tr></thead>
    <tbody>{(keepOrder ? rows : rows.sort((a, b) => b[1].output - a[1].output)).map(([name, v]) =>
      <tr key={name}><td>{name}</td><td>{v.turns}</td>
        {[v.input, v.output, v.cached, v.promptChars].map((n, i) =>
          <td key={i} title={n < 0 ? tr("旧版未记录", "Not recorded by older versions") : n.toLocaleString(locale())}>{n < 0 ? "—" : fmtTokens(n)}</td>)}
      </tr>)}</tbody>
  </table>;
}

const TASK_STATUS: Record<string, string> = {
  todo: tr("待办", "To do"), doing: tr("进行中", "In progress"), blocked: tr("卡住", "Blocked"), review: tr("待验收", "In review"),
  done: tr("完成", "Done"), cancelled: tr("已取消", "Cancelled"), deleted: tr("已删除", "Deleted"),
};

/** 每轮记录（v0.1.29 起）按任务、按天汇总 */
function ResourceView({snap,report,refresh}:{snap:GroupSnapshot;report:UsageReport;refresh:()=>void}){
  const g=snap.group, daily=report.today, cap=g.dailyTokens??0;
  const [value,setValue]=useState(String(cap));
  useEffect(()=>setValue(String(cap)),[cap]);
  const history=report.history??[];
  const label=(id:string)=>memberName(snap.members,id);
  return <section className="resource-view">
    <h3>{tr("今日 Token 预算","Daily token budget")} · {(daily?.used??0).toLocaleString()} / {cap?cap.toLocaleString():tr("不限","Unlimited")}</h3>
    <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
      {cap>0&&<progress max={cap} value={daily?.used??0}/>}
      <input aria-label="Daily token budget" type="number" min="0" max="1000000000000" style={{width:145}} value={value} onChange={e=>setValue(e.target.value)}/>
      <button disabled={!/^\d+$/.test(value)||Number(value)>1e12||Number(value)===cap}
        onClick={()=>fire("updateGroup",g.id,{dailyTokens:Number(value),deferCheckins:!!Number(value)&&!!g.deferCheckins})}>{tr("保存预算","Save budget")}</button>
      <label className="check"><input type="checkbox" disabled={!cap} checked={!!cap&&!!g.deferCheckins}
        onChange={e=>fire("updateGroup",g.id,{deferCheckins:e.target.checked})}/>{tr("用尽后普通定时回访延至次日","Defer routine check-ins when exhausted")}</label>
    </div>
    <p className="hint">{tr("0 关闭。按群时区和轮次开始日累计输入与输出，缓存不重复相加。80% 和 100% 提醒，不中断任务或验收。报告不完整轮次","0 disables. Input + output by turn start in group time, cache not added. Alerts at 80% and 100%, no interruption. Incomplete turns")} {daily?.unknown??0} · {g.workTimeZone||tr("本机时区","Local time")}</p>
    <details><summary>{tr("数据版本与跨成员复用","Data versions and reuse")} · {history.length}</summary>
      <p className="hint">{tr("最近 160 条。同话题、同版本和条件下，5 分钟内的跨成员查询标为复用候选。点击行查看 SHA-256。","Last 160 observations. Same topic, version and query by different members in five minutes. Expand for SHA-256.")}</p>
      <button onClick={refresh}>{tr("刷新记录","Refresh")}</button>
      {history.map((r,i)=><details key={r.at+"-"+i} style={{overflowWrap:"anywhere"}}>
        <summary>{new Date(r.at).toLocaleString()} · {r.task} {r.path} · {r.previous&&<strong>{tr("变更","Changed")} {r.previous.slice(0,10)} → </strong>}{r.hash.slice(0,10)}
          {r.repeat&&" · "+tr("可复用","Reuse candidate")+" "+label(r.repeat)}</summary>
        {r.member&&label(r.member)} · {({table:tr("统计","Table"),plot:tr("绘图","Plot"),input:tr("任务输入","Input"),output:tr("任务输出","Output")})[r.source]} {r.rows!==undefined&&r.rows+tr(" 行"," rows")}<br/>{r.previous&&<>{r.previous} →<br/></>}{r.hash}
      </details>)}
    </details>
  </section>;
}

function TurnLogView({ snap }: { snap: GroupSnapshot }) {
  const [revision,setRevision]=useState(0);
  const [report, setReport] = useState<UsageReport | null>(null);
  const turns = snap.runtimes.map((r) => `${r.turns}/${r.state}`).join(",");
  useEffect(()=>{
    if(!report?.today)return;
    const timer=setTimeout(()=>setRevision(n=>n+1),Math.max(1000,report.today.end-Date.now()+100));
    return ()=>clearTimeout(timer);
  },[report]);
  const taskChanges = snap.tasks.map((t) => t.updatedAt).join(",");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => void hub("usageReport", snap.group.id).then((r) => { if (live) setReport(r); }).catch(() => {}), 150);
    return () => { live = false; clearTimeout(timer); };
  }, [snap.group.id, snap.group.workTimeZone, revision, turns, taskChanges]);
  if (!report) return null;
  const controls=<ResourceView key={snap.group.id} snap={snap} report={report} refresh={()=>setRevision(n=>n+1)}/>;
  if (!report.since) return <>
    {controls}
    <h3>{tr("按任务", "By task")}</h3>
    <p className="hint">{tr("每轮记一条用量（v0.1.29 起）。还没有记录，完成一轮后自动更新。", "Usage is recorded per turn (since v0.1.29). No records yet; updates after each turn.")}</p>
  </>;
  const onTasks = report.total.input - report.untasked.input;
  const share = report.total.input ? Math.round((onTasks / report.total.input) * 100) : 0;
  const cell = (v: number, key: string) => <td key={key} title={v.toLocaleString(locale())}>{fmtTokens(v)}</td>;
  const providerHeads = [tr("接入", "Provider"), tr("轮次", "Turns"), tr("失败或超时", "Failed or timed out"), tr("排队", "Queued"), tr("审批", "Approval"), tr("输入", "Input"), tr("输出", "Output")];
  const taskHeads = [tr("任务", "Task"), tr("状态", "Status"), tr("轮次", "Turns"), tr("输入", "Input"), tr("输出", "Output"), tr("缓存读取", "Cache read"), tr("送审", "Reviews"), tr("成员", "Members")];
  const secs = (ms: number) => tr(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)} s`);
  const o = report.outcomes;
  const since = new Date(report.since).toLocaleString(locale());
  const onTaskTurns = report.total.turns - report.untasked.turns;
  return <>
    {controls}
    {!!report.cliCosts?.length && <>
      <h3>{tr("CLI 上下文开销 · 每轮平均", "CLI context · per-turn averages")}</h3>
      <table className="team-table"><thead><tr>
        {[tr("接入","CLI"),tr("轮次","Turns"),tr("提示字数","Chars"),tr("输入","Input"),tr("缓存读取","Cached"),tr("输出","Output"),tr("轮末上下文","End context")].map(h=><th key={h}>{h}</th>)}
      </tr></thead><tbody>{report.cliCosts.map(p=><tr key={p.provider}>
        <td>{p.provider}</td><td>{p.turns}</td>{cell(p.promptChars,"chars")}{cell(p.input,"input")}{cell(p.cached,"cache")}{cell(p.output,"output")}
        <td title={tr(`有上下文记录的轮次 ${p.contexts}/${p.turns}`,`Context coverage ${p.contexts}/${p.turns}`)}>{p.contextTokens===null?"—":fmtTokens(p.contextTokens)}</td>
      </tr>)}</tbody></table>
      <p className="hint">{tr("各取最近 50 个用量完整的成功轮次。提示按字符计，其余用量按 Token 计。输入含缓存读取和同轮多次请求，轮末上下文仅取 CLI 有上报的样本，不能与输入相加。","Up to 50 successful metered turns per CLI. Input includes cached reads and multiple calls. End context averages available reports only. Do not add it to input.")}</p>
    </>}
    {!!report.recent?.length && <>
      <h3>{tr("近期用量 · 每 50 轮", "Recent usage · 50-turn windows")}</h3>
      <table className="team-table">
        <thead><tr>{[tr("范围","Window"), tr("有用量 / 总轮次","Reported / turns"), tr("输入 + 输出","Input + output"), tr("缓存读取","Cache reads"), tr("工具调用","Tools"), tr("失败或超时","Failed or timed out")].map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{report.recent.map((v,i) => <tr key={i}>
          <td>{i ? tr("此前","Previous") : tr("最近","Latest")}</td><td>{v.turns - v.unknown} / {v.turns}</td>
          {cell(v.input + v.output, "total")}{cell(v.cached, "cache")}<td>{v.tools}</td><td>{v.errors}</td>
        </tr>)}</tbody>
      </table>
      <p className="hint">{tr("按本群实际记录汇总，缓存不重复加总。工作量、模型和缺报会影响比较。", "Recorded usage for this group. Cache reads are not added again. Workload, models and missing reports affect comparisons.")}</p>
    </>}
    {!!report.providers?.length && <>
      <h3>{tr("按接入 · 累计等待", "By provider · total wait")}</h3>
      <table className="team-table"><thead><tr>{providerHeads.map((x) => <th key={x}>{x}</th>)}</tr></thead>
        <tbody>{report.providers.map((p) => <tr key={p.provider}><td title={p.provider}>{p.label ?? p.provider}</td><td>{p.turns}</td><td>{p.errors}</td>
          <td>{secs(p.queueMs)}</td><td>{secs(p.approvalMs)}</td>{cell(p.input, "in")}{cell(p.output, "out")}</tr>)}</tbody>
      </table>
      <p className="hint">{tr("从本次升级开始记录，按接入 ID 合并同一接入下的站点。排队包括等待写入范围和并发名额。", "Recorded since this upgrade; sites under the same provider are merged by provider ID. Queued time includes waiting for write scope and concurrency slots.")}</p>
    </>}
    {o && <>
      <h3>{tr("执行情况", "Outcomes")}</h3>
      <p>{tr(
        `超时 ${o.timeout} · 失败 ${o.failed} · 中断 ${o.interrupted} · 重试 ${o.retried} · 工具调用 ${o.tools}`,
        `Timed out ${o.timeout} · Failed ${o.failed} · Interrupted ${o.interrupted} · Retried ${o.retried} · Tool calls ${o.tools}`,
      )}</p>
      <p className="hint">{tr("仅统计已记录的轮次。按天以结束时间为准，工具数不含群聊工具。", "Counts recorded turns only. Days go by end time; tool calls exclude group chat tools.")}</p>
    </>}
    <h3>{tr("按任务", "By task")}</h3>
    <p className="hint">
      {tr(
        `从 ${since} 起每轮记一条，共 ${report.total.turns} 轮，其中 ${onTaskTurns} 轮算到了任务上，占输入的 ${share}%。`,
        `One record per turn since ${since}: ${plural(report.total.turns, "turn")} in total, ${onTaskTurns} attributed to tasks (${share}% of input).`,
      )}{" "}
      {tr(
        "没有为任务叫醒的轮次，算到这一轮改过状态的任务；都没有时，算到成员手上唯一在做或在验收的任务，记为推断。多次送审可能存在返工。缓存可能已计入输入，口径因接入而异。",
        "Turns not woken for a task count toward a task whose status changed that turn; failing that, toward the member's only task in progress or in review, marked as inferred. Repeated reviews may mean rework. Cache may already be included in input, depending on the provider.",
      )}
    </p>
    {report.tasks.length ? <table className="team-table">
      <thead><tr>{taskHeads.map((v) => <th key={v}>{v}</th>)}</tr></thead>
      <tbody>{[...report.tasks].sort((a, b) => b.input - a.input).map((t) =>
        <tr key={t.taskId}>
          <td title={t.title}>{t.code} {t.title}</td>
          <td>{TASK_STATUS[t.status] ?? t.status}</td>
          <td title={t.guessed ? tr(`其中 ${t.guessed} 轮是推断的`, `${t.guessed} inferred`) : undefined}>{t.turns}{t.guessed ? tr(`（推断 ${t.guessed}）`, ` (${t.guessed} inferred)`) : ""}</td>
          {cell(t.input, "i")}{cell(t.output, "o")}{cell(t.cached, "c")}
          <td>{t.reviews}</td>
          <td>{t.members.join(tr("、", ", "))}</td>
        </tr>)}</tbody>
    </table> : <p className="hint">{tr("还没有算到任务上的轮次。", "No turns attributed to tasks yet.")}</p>}
    <h3>{tr("按天", "By day")}</h3>
    <UsageTable rows={report.days.map((d) => [d.day, d] as [string, UsageBucket])} keepOrder />
  </>;
}

function FeatureTable({snap}:{snap:GroupSnapshot}) {
  const usage=snap.features;
  if(!usage)return null;
  const labels:Record<string,string>={
    member_guide:tr("成员手册","Guide"),post_message:tr("群消息","Message"),share_artifact:tr("成果卡","Artifact"),
    update_task:tr("更新任务","Update task"),request_approval:tr("申请审批","Approval"),read_spec:tr("查规格","Read spec"),
    compact_spec:tr("压缩规格","Compact spec"),read_context:tr("批量查询","Batch lookup"),read_history:tr("读历史","Read history"),search_history:tr("搜历史","Search"),
    create_task:tr("派任务","Create task"),cancel_task:tr("撤任务","Cancel task"),capture_page:tr("截网页","Capture"),
    schedule_wake:tr("预约唤醒","Schedule"),conclude_discussion:tr("讨论结论","Conclude"),hand_off:tr("交接","Hand off"),steer_member:tr("提醒成员","Steer"),
  };
  const rows=usage.names.map(name=>({name,...(usage.tools[name]??{calls:0,errors:0,last:0})})).sort((a,b)=>b.calls-a.calls);
  const stale=(last:number)=>Date.now()-(last||usage.since)>=30*86400000;
  return <details className="feature-usage">
    <summary>{tr("群功能使用情况","Group tools")} · {rows.filter(r=>r.calls).length}/{rows.length} · {tr("近30天未用","Inactive for 30 days")} {rows.filter(r=>stale(r.last)).length}</summary>
    <p className="hint">{tr("从以下日期起，按本群成员实际调用累计。异常计入调用，审批被拒属于正常返回。","Counts include errors. Approval denials are normal responses. Tracking since")} {new Date(usage.since).toLocaleDateString(locale())}</p>
    <table className="team-table"><thead><tr><th>{tr("功能","Feature")}</th><th>{tr("调用","Calls")}</th><th>{tr("异常","Errors")}</th><th>{tr("最近使用","Last used")}</th></tr></thead>
    <tbody>{rows.map(({name,calls,errors,last})=><tr key={name}><td title={name}>{labels[name]??name}</td><td>{calls}</td><td>{errors}</td><td>
      {last?new Date(last).toLocaleDateString(locale()):tr("尚未使用","Unused")}{stale(last)&&<strong> · 30d+</strong>}
    </td></tr>)}</tbody></table>
  </details>;
}

function UsageView({ snap }: { snap: GroupSnapshot }) {
  const byMember: [string, UsageBucket][] = [];
  const byReason = new Map<string, UsageBucket>();
  function merge(map: Map<string, UsageBucket>, name: string, stats: UsageBucket) {
    const total = map.get(name) ?? { turns: 0, input: 0, output: 0, cached: 0, promptChars: 0, unknown: 0 };
    for (const k of Object.keys(total) as (keyof UsageBucket)[]) total[k] += stats[k];
    map.set(name, total);
  }
  for (const rt of snap.runtimes) {
    const { inputTokens, outputTokens, cachedInputTokens } = rt.usage;
    byMember.push([memberName(snap.members, rt.memberId), { turns: rt.turns, input: inputTokens ?? 0, output: outputTokens ?? 0,
      cached: cachedInputTokens ?? 0, promptChars: -1, unknown: 0 }]);
    for (const [k, b] of Object.entries(rt.breakdown?.reasons ?? {})) merge(byReason, REASONS[k] ?? k, b);
  }
  const missing = [...byReason.values()].reduce((sum, v) => sum + v.unknown, 0);
  return <>
    <h3>{tr("当前成员累计用量", "Total usage by current members")}</h3>
    <p className="hint">{tr("各接入的输入、输出和缓存 Token 按原始口径分列。缓存可能已计入输入，不相加或抵扣。这里不估算费用。", "Input, output and cache tokens are listed as each provider reports them. Cache may already be included in input, so they aren't added or offset. No cost estimates here.")}</p>
    <UsageTable rows={byMember} />
    <FeatureTable snap={snap} />
    <h3>{tr("按唤醒原因", "By wake reason")}</h3>
    <p className="hint">
      {tr("以下从升级后开始统计。提示字数仅指群匠构造的提示。", "Counted since the upgrade. Prompt chars cover only prompts built by CrewDesk.")}
      {missing > 0 && tr(`其中 ${missing} 轮没有完整用量，合计仅含已上报部分。`, ` ${plural(missing, "turn")} lacked full usage; totals include only what was reported.`)}
    </p>
    <UsageTable rows={[...byReason]} />
    <TurnLogView key={snap.group.id} snap={snap} />
  </>;
}

function MemoryView({ snap, close }: { snap: GroupSnapshot; close: () => void }) {
  const active = useApp((s) => s.activeTopicId);
  const notes = snap.group.teamNotes ?? [];
  const blank = (): TeamNote => ({ id: "", topicId: active ?? undefined, kind: "约定", priority: "P2", text: "", updatedAt: 0 });
  const [draft, set] = useState(blank);
  const [busy, setBusy] = useState(false);
  async function save(remove?: TeamNote) {
    if (remove && !(await confirmDialog({
      title: tr("删除这条团队记忆？", "Delete this team memory?"),
      message: tr("后续唤醒不再带入，已发给成员的历史内容仍会保留。", "Future wakes won't include it. What members have already received stays in their history."),
      okText: tr("删除", "Delete"), danger: true,
    }))) return;
    const old = notes.find((n) => n.id === draft.id);
    if (!remove && old?.priority === "P0" && (draft.priority !== "P0" || draft.topicId !== old.topicId || (old.manualApproval && !draft.manualApproval)) &&
      !(await confirmDialog({
        title: tr("更改核心规则？", "Change a core rule?"),
        message: tr("原范围可能不再受到这条规则保护。", "The original scope may no longer be protected by this rule."),
        okText: tr("确认更改", "Change"), danger: true,
      }))) return;
    setBusy(true);
    try {
      const next = notes.filter((n) => n.id !== (remove ?? draft).id);
      if (!remove) next.unshift({ ...draft, id: draft.id || crypto.randomUUID() });
      await hub("updateGroup", snap.group.id, { teamNotes: next });
      if (!remove || draft.id === remove.id) set(blank());
    } catch { /* hub 已提示 */ } finally { setBusy(false); }
  }
  return <>
    <p className="hint">{tr(
      "只保存你确认的内容。默认限当前话题，填关键词后仅在唤醒原因或触发消息命中时带入。P0 在适用范围内每轮完整带入。其余记忆按 P1 到 P3 共用 1,800 字。",
      "Only what you confirm is saved. Defaults to the current topic; with a keyword, it's included only when the wake reason or triggering message matches. P0 is included in full every turn within its scope. Other memories share 1,800 characters, P1 to P3 in order.",
    )}</p>
    <div className="team-editor">
      <select aria-label={tr("记忆类型", "Memory type")} value={draft.kind} onChange={(e) => set({ ...draft, kind: e.target.value as TeamNote["kind"] })}>
        {NOTE_KINDS.map((k) => <option key={k} value={k}>{noteKindLabel(k)}</option>)}
      </select>
      <select aria-label={tr("记忆范围", "Memory scope")} value={draft.topicId ?? ""} onChange={(e) => set({ ...draft, topicId: e.target.value || undefined })}>
        <option value="">{tr("整个群", "Whole group")}</option>
        {snap.topics.map((t) => <option key={t.id} value={t.id}>{tr("仅限 · ", "Only · ")}{topicLabel(t.name)}</option>)}
      </select>
      <select aria-label={tr("记忆优先级", "Memory priority")} value={draft.priority ?? "P2"} onChange={(e) => set({ ...draft, priority: e.target.value as TeamNote["priority"], keyword: e.target.value === "P0" ? undefined : draft.keyword, manualApproval: undefined })}>
        {Object.entries(PRIORITIES).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
      </select>
      {draft.priority === "P0"
        ? <label className="check"><input type="checkbox" checked={!!draft.manualApproval} onChange={(e) => set({ ...draft, manualApproval: e.target.checked })} />{tr("本范围内群匠审批须人工确认", "In this scope, CrewDesk approvals need your manual confirmation")}</label>
        : <input aria-label={tr("关键词", "Keyword")} maxLength={40} placeholder={tr("关键词（可选）", "Keyword (optional)")} value={draft.keyword ?? ""} onChange={(e) => set({ ...draft, keyword: e.target.value })} />}
      <input aria-label={tr("来源消息编号", "Source message number")} type="number" min={1} placeholder={tr("来源消息编号（可选）", "Source message # (optional)")} value={draft.source ?? ""} onChange={(e) => set({ ...draft, source: e.target.value ? Number(e.target.value) : undefined })} />
      <textarea aria-label={tr("记忆正文", "Memory text")} rows={3} maxLength={400} placeholder={tr("例如：验收前先核对原始数据，保留单位和日期。", "e.g. Check the raw data before review; keep units and dates.")} value={draft.text} onChange={(e) => set({ ...draft, text: e.target.value })} />
      <div className="team-row"><span className="hint">{tr(`${notes.length} / 40 条 · ${draft.text.length} / 400 字`, `${notes.length} / 40 notes · ${draft.text.length} / 400 chars`)}</span>
        {draft.id && <button className="btn sm" onClick={() => set(blank())}>{tr("取消编辑", "Cancel edit")}</button>}
        <button className="btn sm primary" disabled={!draft.text.trim() || busy} onClick={() => void save()}>{draft.id ? tr("更新记忆", "Update memory") : tr("保存记忆", "Save memory")}</button>
      </div>
    </div>
    {notes.map((n) => <article key={n.id}>
      <div className="team-row"><b>{n.priority ?? "P2"} · {noteKindLabel(n.kind)}{n.manualApproval && tr(" · 人工审批", " · Manual approval")}</b><span className="hint">{n.topicId ? snap.topics.find((t) => t.id === n.topicId)?.name : tr("整个群", "Whole group")} · {new Date(n.updatedAt).toLocaleDateString(locale())}{n.keyword && " · " + n.keyword}</span>
        {n.source && <button className="link-btn" onClick={() => { close(); void jumpToRef(n.source!); }}>#{n.source}</button>}
        <button className="link-btn" onClick={() => set(n)}>{tr("编辑", "Edit")}</button>
        <button className="link-btn" disabled={busy} onClick={() => void save(n)}>{tr("删除", "Delete")}</button>
      </div><p>{n.text}</p>
    </article>)}
  </>;
}

/** 数字设置：改完离开输入框再保存，免得每敲一个字就校验一次 */
function NumberSetting({ label, value, min, max, hint, save }: { label: string; value: number; min: number; max: number; hint?: string; save: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n) || n === value) { setText(String(value)); return; }
    save(n);
  };
  return <label>{label}　<input type="number" min={min} max={max} step={1000} style={{ width: "8em" }} value={text}
    onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />{hint && <em className="hint">　{hint}</em>}</label>;
}

/** 群的工作时区：常用的直接选，别的填 IANA 名字 */
function TimeZoneSetting({ g }: { g: Group }) {
  const value = g.workTimeZone ?? "";
  const known = !value || WORK_TIME_ZONES.some((z) => z.id === value);
  const [custom, setCustom] = useState(known ? "" : value);
  const [other, setOther] = useState(!known);
  useEffect(() => { if (value && !WORK_TIME_ZONES.some((z) => z.id === value)) { setOther(true); setCustom(value); } }, [value]);
  const save = (tz: string) => fire("updateGroup", g.id, { workTimeZone: tz });
  const commit = () => {
    const tz = custom.trim();
    if (!tz || tz === value) return;
    if (!validTimeZone(tz)) { setCustom(value); return; }
    save(tz);
  };
  return <label>{tr("群的工作时区", "Group work time zone")}　<select aria-label={tr("群的工作时区", "Group work time zone")} value={other ? "__other" : value} onChange={(e) => {
    if (e.target.value === "__other") { setOther(true); return; }
    setOther(false);
    save(e.target.value);
  }}>
    <option value="">{tr("跟随本机", "Same as this computer")}</option>
    {WORK_TIME_ZONES.map((z) => <option key={z.id} value={z.id}>{tr(`${z.label}（${z.id}）`, `${z.label} (${z.id})`)}</option>)}
    <option value="__other">{tr("其他…", "Other…")}</option>
  </select>{other && <input aria-label={tr("时区名", "Time zone name")} placeholder={tr("如 Asia/Shanghai", "e.g. Asia/Shanghai")} style={{ width: "12em", marginLeft: "0.5em" }} value={custom}
    onChange={(e) => setCustom(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />}</label>;
}

/** 最近一次自动压缩：看压缩前原文、一键还原 */
function CompactionView({ snap }: { snap: GroupSnapshot }) {
  const last = snap.group.lastSpecCompaction;
  const [original, setOriginal] = useState<string>();
  useEffect(() => { setOriginal(undefined); }, [last?.before]);
  if (!last) return null;
  const who = snap.members.find((m) => m.id === last.memberId)?.name ?? tr("已离群成员", "Former member");
  const changed = snap.spec.length !== last.afterChars;
  const restore = async () => {
    const ok = await confirmDialog({
      title: tr("把 SPEC.md 还原到压缩前？", "Restore SPEC.md to before compaction?"),
      message: changed
        ? tr("压缩之后 SPEC.md 又改过，还原会丢掉这些改动。SPEC-归档.md 保留不动。", "SPEC.md has changed since the compaction, and restoring will discard those changes. SPEC-归档.md is left as is.")
        : tr("SPEC.md 换回压缩前的全文，SPEC-归档.md 保留不动。", "SPEC.md goes back to the full text from before compaction. SPEC-归档.md is left as is."),
      okText: tr("还原", "Restore"), danger: changed,
    });
    if (ok) fire("restoreSpec", snap.group.id, changed);
  };
  const at = new Date(last.at).toLocaleString(locale());
  const before = last.beforeChars.toLocaleString(locale());
  const after = last.afterChars.toLocaleString(locale());
  const archived = last.archivedChars.toLocaleString(locale());
  const restoredAt = last.restoredAt ? new Date(last.restoredAt).toLocaleString(locale()) : "";
  return <>
    <h3>{tr("最近一次压缩 · ", "Last compaction · ")}{last.taskCode}</h3>
    <p>{tr(
      `${at} · ${who} · ${before} → ${after} 字 · ${archived} 字原文挪进 SPEC-归档.md${last.restoredAt ? ` · 已于 ${restoredAt} 还原` : ""}`,
      `${at} · ${who} · ${before} → ${after} chars · ${archived} chars of original moved to SPEC-归档.md${last.restoredAt ? ` · restored ${restoredAt}` : ""}`,
    )}</p>
    {last.rulesMoved?.length ? <details open><summary>{tr(
      `挪进归档的 ${last.rulesMoved.length} 行约束 · 理由：${last.reason}`,
      `${plural(last.rulesMoved.length, "constraint line")} moved to the archive · Reason: ${last.reason}`,
    )}</summary>
      <pre style={{ whiteSpace: "pre-wrap" }}>{last.rulesMoved.join("\n")}</pre></details> : null}
    <div className="team-row">
      <button className="btn sm" onClick={() => void hub("specSnapshot", snap.group.id, last.before).then(setOriginal).catch(() => {})}>{tr("查看压缩前原文", "View pre-compaction text")}</button>
      {!last.restoredAt && <button className="btn sm" disabled={snap.group.frozen} onClick={() => void restore()}>{tr("还原到压缩前", "Restore pre-compaction version")}</button>}
    </div>
    {original !== undefined && <pre style={{ whiteSpace: "pre-wrap", maxHeight: "40vh", overflow: "auto" }}>{original}</pre>}
  </>;
}

const RECEIPT_STATUS: Record<PromptReceipt["status"], string> = {
  sending: tr("发送中", "Sending"), completed: tr("已完成", "Completed"), interrupted: tr("已中断", "Interrupted"), failed: tr("失败", "Failed"),
};

function ContextView({ snap }: { snap: GroupSnapshot }) {
  const active = useApp((s) => s.activeTopicId);
  const members = snap.members.filter((m) => !m.removed);
  const [id, choose] = useState(members[0]?.id ?? "");
  const [receipt, show] = useState<PromptReceipt | null>(null);
  const [refresh, reload] = useState(0);
  const fold = specPreview(snap.spec);
  const [saved, setSaved] = useState<string>();
  const version = snap.group.foldedSpecVersion;
  useEffect(() => {
    let live = true;
    setSaved(undefined);
    if (version) void hub("specSnapshot", snap.group.id, version).then((text) => { if (live) setSaved(text); }).catch(() => {});
    return () => { live = false; };
  }, [snap.group.id, version]);
  const folded = !!version && saved === snap.spec;
  const previous = receipt?.specStart === undefined ? "" :
    receipt.prompt.slice(receipt.specStart, receipt.specStart + receipt.specChars);
  const rules = coreRules(snap.group.teamNotes, active ?? "");
  const recalls = snap.events.filter((e) => e.kind === "message" && "recalledAt" in e.payload && e.payload.recalledAt).map((e) => e.id).join(",");
  useEffect(() => {
    let live = true;
    show(null);
    if (id) void hub("lastPrompt", snap.group.id, id).then((r) => { if (live) show(r); }).catch(() => {});
    return () => { live = false; };
  }, [id, refresh, snap.group.id, snap.group.teamNotes, recalls]);
  return <>
    <h3>{tr("成员上下文上限", "Member context limits")}</h3>
    <p className="hint">{tr(
      "未上报用量时，根据可见消息和工具记录估算，可能遗漏隐藏内容。单独设置会替代群的 token 上限，百分比阈值仍生效。按轮检查，单轮内可能超出。达到阈值后会额外请求一次交接摘要，再换新会话。调低时不会中断正在执行的任务。",
      "Missing context usage is estimated from visible messages and tool activity. Hidden content may be missed. Overrides the group token cap. The percentage still applies. A turn may exceed the limit. Switching sessions takes one extra summary request and does not interrupt active work.",
    )}</p>
    {members.map((member) => {
      const ctx = snap.runtimes.find((r) => r.memberId === member.id)?.context;
      return <div className="ctx-limit-row" key={member.id}>
        <b className="ellipsis" title={member.name}>{member.name}</b>
        <span className="num muted">{ctx ? (ctx.estimated ? tr("估算 ", "Est. ") : tr("已用 ", "Used ")) + fmtTokens(ctx.used) : tr("暂无用量", "No usage yet")}</span>
        <ContextLimit member={member} group={snap.group} />
      </div>;
    })}
    <CompactionView snap={snap} />
    <h3>SPEC · {folded ? tr("已折叠历史", "History folded") : tr("全文", "Full text")}</h3>
    {version && <>
      {saved && !folded && <p className="hint">{tr("原文已变化，已改用全文。旧版快照仍可查看。", "The source has changed, so the full text is used again. The old snapshot is still viewable.")}</p>}
      {saved && <details><summary>{tr("查看确认时的原文 · ", "View text as confirmed · ")}{version.slice(0, 12)}</summary><pre style={{ whiteSpace: "pre-wrap" }}>{saved}</pre></details>}
      <button className="btn sm" onClick={() => fire("setSpecFold", snap.group.id, "", false)}>{tr("恢复每轮全文", "Send full text every turn again")}</button>
    </>}
    {fold.omitted.length > 0 && !folded && !snap.group.requireFullSpec && <details>
      <summary>{tr(
        `核对 ${fold.omitted.length} 个历史章节 · 每次可少发 ${snap.spec.length - fold.text.length} 字`,
        `Review ${plural(fold.omitted.length, "history section")} · saves ${snap.spec.length - fold.text.length} chars per wake`,
      )}</summary>
      <p className="hint">{tr(
        "请确认以下章节没有仍然生效的要求。折叠只影响唤醒提示，磁盘原文不变，成员可以补读。文件变化后自动使用全文。",
        "Make sure these sections contain no requirements still in force. Folding only affects wake prompts; the file on disk is unchanged and members can still read it. The full text is used again once the file changes.",
      )}</p>
      <pre style={{ whiteSpace: "pre-wrap" }}>{fold.omitted.join("\n")}</pre>
      <button disabled={snap.group.frozen} className="btn sm" onClick={() => fire("setSpecFold", snap.group.id, snap.spec, true)}>{tr("确认折叠这些历史章节", "Fold these history sections")}</button>
    </details>}
    {!fold.omitted.length && <p className="hint">{tr("未找到可折叠的独立历史章节。保留完整 SPEC。", "No standalone history sections to fold. Keeping the full SPEC.")}</p>}
    <h3>{tr(`当前话题 · 核心规则 ${rules.length} 条`, `Current topic · ${plural(rules.length, "core rule")}`)}</h3>
    {rules.map((n) => <article key={n.id}><p>{n.manualApproval && tr("【人工审批】", "[Manual approval] ")}{n.text}</p></article>)}
    <div className="team-row">
      <select aria-label={tr("预览成员", "Preview member")} value={id} onChange={(e) => choose(e.target.value)}>
        {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
      <button className="btn sm" onClick={() => reload(refresh + 1)}>{tr("刷新最近一次唤醒", "Refresh last wake")}</button>
    </div>
    <p className="hint">{tr(
      "预览缓存仅在内存中保存。显示群匠交给接入层的提示，不含厂商提示、历史和后续插话。已发出的内容无法收回。",
      "The preview cache lives in memory only. It shows the prompt CrewDesk handed to the provider, without vendor prompts, history or later steering messages. What's been sent can't be taken back.",
    )}</p>
    {receipt ? <>
      <p>{snap.topics.find((t) => t.id === receipt.topicId)?.name} · {new Date(receipt.at).toLocaleString(locale())} · {RECEIPT_STATUS[receipt.status]}</p>
      <p>{tr(
        `P0 ${receipt.coreCount} 条${receipt.manualApproval ? " · 人工审批" : ""} · SPEC ${receipt.specChars} 字 · ${receipt.specVersion.slice(0, 12)} · 预算略过普通记忆 ${receipt.omittedNotes} 条`,
        `P0 ${plural(receipt.coreCount, "rule")}${receipt.manualApproval ? " · Manual approval" : ""} · SPEC ${receipt.specChars} chars · ${receipt.specVersion.slice(0, 12)} · ${plural(receipt.omittedNotes, "regular memory", "regular memories")} skipped for budget`,
      )}</p>
      {previous !== (folded ? fold.text : snap.spec) && <p role="status">{tr("SPEC 已变化。下次唤醒将重新读取，当前轮不会自动重启。", "SPEC has changed. The next wake will reread it; the current turn won't restart.")}</p>}
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "42vh", overflow: "auto" }}>{receipt.prompt}</pre>
    </> : <p className="hint">{tr("暂无可预览的唤醒记录", "No wake to preview yet")}</p>}
  </>;
}

/** 标签页：值保持中文（存在 state 里），显示按语言 */
const TABS: [string, string][] = [
  ["协作方式", tr("协作方式", "Working style")],
  ["知识图谱", tr("知识图谱","Graph")],
  ["技能中心", tr("技能中心", "Skills")],
  ["团队记忆", tr("团队记忆", "Team memory")],
  ["上下文", tr("上下文", "Context")],
  ["用量分析", tr("用量分析", "Usage")],
];

export function TeamButton({ snap }: { snap: GroupSnapshot }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("协作方式");
  const [skillSearch, setSkillSearch] = useState("");
  const g = snap.group;
  return <>
    <button className="btn sm" aria-label={tr("团队协作", "Collaboration")} title={tr("团队协作、记忆与用量", "Collaboration, memory and usage")} onClick={() => setOpen(true)}><IUsers size={14} /><span className="btn-label">{tr("协作", "Collaboration")}</span></button>
    {open && <Modal title={tr("团队协作", "Collaboration")} wide className="team-panel" noAutoFocus onClose={() => setOpen(false)}>
      <div className="team-tabs">{TABS.map(([v, label]) =>
        <button className="btn sm" key={v} aria-pressed={tab === v} onClick={() => {setSkillSearch("");setTab(v);}}>{label}</button>)}</div>
      {tab === "知识图谱" ? <ProjectGraph key={g.id} snap={snap} assign={()=>{setSkillSearch("graphify");setTab("技能中心");}}/> :
        tab === "技能中心" ? <SkillCenter key={g.id} snap={snap} initial={skillSearch} /> :
        tab === "团队记忆" ? <MemoryView snap={snap} close={() => setOpen(false)} /> :
        tab === "上下文" ? <ContextView key={g.id} snap={snap} /> :
        tab === "用量分析" ? <UsageView snap={snap} /> : <>
          <label className="check"><input type="checkbox" checked={!!g.adaptive} onChange={(e) => fire("updateGroup", g.id, { adaptive: e.target.checked })} />
            <span>{tr("按问题选择协作方式", "Choose the working style per question")}<em className="hint">{tr(
              "有主持人的全员话题中，普通问题、调研和审阅优先交给匹配的只读成员。可写成员只作推荐。复杂任务交给主持人统筹。明确 @、带附件、追加、私聊和讨论沿用原规则。",
              "In all-member topics with a host, simple questions, research and reviews go first to a matching read-only member; writer members are only suggested. Complex tasks go to the host to coordinate. Explicit @mentions, attachments, follow-ups, DMs and discussions follow the usual rules.",
            )}</em></span></label>
          <label className="check"><input type="checkbox" checked={!!g.localTaskSearch} onChange={(e) => fire("updateGroup", g.id, { localTaskSearch: e.target.checked })} />
            <span>{tr("本地语义检索任务记忆", "Search task memory locally by meaning")}<em className="hint">{tr(
              "发送「查历史：日期、口令」可预取本话题的旧用户消息，最多四项。成员查询过往用户要求或任务记录且关键词未完整命中时，将问题和本话题的相关片段交给本机 BGE-M3 排序。优先使用独立模型包，也可用随包引擎或 Ollama。首次查询按需建立本地索引，关闭会清除本群向量。不可用时保留关键词结果。",
              "Use “recall: date, code” to prefetch up to four queries from prior user messages in this topic. When a user or task history search lacks a full keyword match, local BGE-M3 ranks the query and topic excerpts using the model pack, bundled engine or Ollama. Turning this off clears this group’s vectors. Keyword search still works offline.",
            )}</em></span></label>
          <MemoryEngine key={g.id} id={g.id} enabled={!!g.localTaskSearch}/>
          <label className="check"><input type="checkbox" checked={!!g.compactDigest} onChange={(e) => fire("updateGroup", g.id, { compactDigest: e.target.checked })} />
            <span>{tr("精简自动批准记录", "Compact auto-approval records")}<em className="hint">{tr(
              "增量摘要中两条以上自动通过的审批合并为条数提示。待批、拒绝、人工批准和本轮触发记录保留，原文仍可查询。",
              "In the digest, two or more auto-approvals collapse into a count. Pending, denied, manually approved and this turn's triggering records stay, and the originals remain searchable.",
            )}</em></span></label>
          <label>{tr("切换接入时的会话策略", "Session policy when switching providers")}　<select aria-label={tr("切换接入时的会话策略", "Session policy when switching providers")} value={g.sessionPolicy ?? "smart"} onChange={(e) => fire("updateGroup", g.id, { sessionPolicy: e.target.value as NonNullable<typeof g.sessionPolicy> })}>
            <option value="smart">{tr("智能续接（默认）", "Smart resume (default)")}</option><option value="isolated">{tr("独立会话", "Isolated sessions")}</option><option value="fresh">{tr("全新会话", "Fresh sessions")}</option>
          </select></label>
          <p className="hint">{tr(
            "智能续接允许新站点接收旧对话。独立会话按站点保存，切回时恢复。全新会话每次换站都重新开始。切到更严格的策略后下轮新开会话。群聊、任务和 SPEC 始终共享。",
            "Smart resume lets the new site pick up the old conversation. Isolated sessions are kept per site and restored when you switch back. Fresh sessions start over on every switch. After moving to a stricter policy, the next turn starts a new session. Group chat, tasks and SPEC are always shared.",
          )}</p>
          <label className="check"><input type="checkbox" data-checkpoint-renewal checked={!!g.checkpointRenewal} onChange={e=>fire("updateGroup",g.id,{checkpointRenewal:e.target.checked})}/>
            <span>{tr("按检查点提前换会话（实验）","Early checkpoint renewal (experimental)")}<em className="hint">{tr(
              "Claude、Codex、agy 活跃会话达到 64K Token 后，若上轮最后留了完整检查点，单独发送「继续 T-1」可在新会话接力。并行任务、排队或检查点失效时跳过。旧会话未记录在检查点或群里的细节可能丢失，缓存会重建。默认关闭。",
              "After 64K tokens and a final checkpoint, send ‘continue T-1’ in the same active CLI session to start fresh. Skips queued or parallel work and stale checkpoints. Unrecorded details may be lost and caches rebuilt. Off by default."
            )}</em></span></label>
          <label>{tr("上下文超过多少时自动换新会话", "Start a new session when context exceeds")}　<select aria-label={tr("自动换新会话", "Auto new session")} value={g.autoFreshAt ?? DEFAULT_AUTO_FRESH_AT} onChange={(e) => fire("updateGroup", g.id, { autoFreshAt: Number(e.target.value) })}>
            {[...new Set([0, 50, 60, 70, 80, DEFAULT_AUTO_FRESH_AT, 90, g.autoFreshAt ?? DEFAULT_AUTO_FRESH_AT])].sort((a, b) => a - b).map((v) =>
              <option key={v} value={v}>{v === 0 ? tr("不自动换", "Never") : `${v}%${v === DEFAULT_AUTO_FRESH_AT ? tr("（默认）", " (default)") : ""}`}</option>)}
          </select></label>
          <p className="hint">{tr(
            "百分比需要已知的窗口大小。过了阈值，这一轮结束后先让它在旧会话里写一份交接摘要（不发到群里），下次叫醒时开新会话，带上摘要和最近的话题消息。每轮读的上下文变小，省 token；代价是换的那次多一问。",
            "Percentages require a known context window. Past the threshold, when the turn ends the member writes a handoff summary in the old session (not posted to the group); the next wake starts a new session with that summary and recent topic messages. Smaller context per turn saves tokens, at the cost of one extra request at the switch.",
          )}</p>
          <label>{tr("上下文到多少 token 时自动换新会话", "Start a new session when context reaches")}　<select aria-label={tr("自动换新会话的 token 上限", "Auto new session token cap")} value={g.autoFreshTokens ?? DEFAULT_AUTO_FRESH_TOKENS} onChange={(e) => fire("updateGroup", g.id, { autoFreshTokens: Number(e.target.value) })}>
            {[...new Set([0, 50_000, 75_000, 100_000, 150_000, 200_000, 250_000, 300_000, 400_000, g.autoFreshTokens ?? DEFAULT_AUTO_FRESH_TOKENS])].sort((a, b) => a - b).map((v) =>
              <option key={v} value={v}>{v === 0 ? tr("不限制（默认）", "No cap (default)") : `${Math.round(v / 1000)}K`}</option>)}
          </select></label>
          <p className="hint">{tr(
            "和上面的百分比哪个先到算哪个。窗口 100 万的模型按 86% 要滚到 86 万才换，而每一步工具调用都要重读整段上下文；设一个绝对上限，会话更早换新，每步读得更少。调小更省，但交接更频繁、细节更容易丢。用生信工作室预设建的群默认 250K。",
            "Whichever comes first, this or the percentage above. A model with a 1M window only switches at 860K under the 86% rule, and every tool step rereads the whole context; an absolute cap switches sooner so each step reads less. Lower saves more, but hand-offs happen more often and details are easier to lose. Groups created from a bioinformatics studio preset default to 250K.",
          )}</p>
          <label>{tr("Codex 成员的上下文上限", "Codex members' context cap")}　<select aria-label={tr("Codex 上下文上限", "Codex context cap")} value={g.codexContextCap ?? DEFAULT_CODEX_CONTEXT_CAP} onChange={(e) => fire("updateGroup", g.id, { codexContextCap: Number(e.target.value) })}>
            {[...new Set([0, 128_000, 200_000, DEFAULT_CODEX_CONTEXT_CAP, 400_000, g.codexContextCap ?? DEFAULT_CODEX_CONTEXT_CAP])].sort((a, b) => a - b).map((v) =>
              <option key={v} value={v}>{v === 0 ? tr("不限制", "No cap") : `${Math.round(v / 1000)}K${v === DEFAULT_CODEX_CONTEXT_CAP ? tr("（默认）", " (default)") : ""}`}</option>)}
          </select></label>
          <p className="hint">{tr(
            "按 OpenAI API 的价目，一次请求的输入超过 272K token，整次按长上下文价收（输入 2 倍）。设了上限，Codex 成员启动时把窗口和自动压缩压到上限以内（压缩在 90%），上面的「自动换新会话」也按这个窗口算。只往小调：模型窗口本来就不超过上限时不改。下次叫醒时生效。用 ChatGPT 账号登录时扣的是额度，不按 token 收费。",
            "Under OpenAI API pricing, a request whose input exceeds 272K tokens is billed entirely at the long-context rate (2x input). With a cap, Codex members start with their window and auto-compaction held under it (compaction at 90%), and the auto new session above uses that window too. It only lowers: if the model's window is already within the cap, nothing changes. Takes effect on the next wake. With a ChatGPT sign-in, usage comes out of your plan's limits rather than per-token billing.",
          )}</p>
          <TimeZoneSetting g={g} />
          <p className="hint">{tr(
            "成员约回来的 ⏰ 时间、成员卡上的回来时间都按这个时区显示；每次唤醒时提示里写上这个时区的「现在」和本机时间，成员不用自己换算。",
            "Members' ⏰ check-in times and the return times on member cards use this time zone. Each wake prompt states the current time in this zone and on this computer, so members don't have to convert.",
          )}</p>
          <label>{tr("SPEC.md 超长时", "When SPEC.md gets too long")}　<select aria-label={tr("SPEC 超长时", "When SPEC gets too long")} value={g.specCompact ?? "auto"} onChange={(e) => fire("updateGroup", g.id, { specCompact: e.target.value as NonNullable<Group["specCompact"]> })}>
            <option value="auto">{tr("派成员压缩（默认）", "Assign a member to compact it (default)")}</option><option value="suggest">{tr("只派只读评估", "Assign a read-only review only")}</option><option value="off">{tr("不处理", "Do nothing")}</option>
          </select></label>
          <NumberSetting label={tr("超过多少字处理", "Act above (chars)")} value={specLimits(g).limit} min={2000} max={200000} save={(n) => fire("updateGroup", g.id, { specLimit: n })} />
          <NumberSetting label={tr("压缩目标字数", "Target length (chars)")} value={specLimits(g).target} min={1000} max={200000} hint={tr("压不到也不算失败", "Missing it isn't a failure")} save={(n) => fire("updateGroup", g.id, { specTarget: n })} />
          <p className="hint">{tr(
            "压缩时成员把新稿交给群匠检查：原文每一行要在新 SPEC 或 SPEC-归档.md 里，含约束的行要留在 SPEC 里（挪走须说明理由）。写入前存原文快照，可在「上下文」页一键还原。一天最多派一次，确认派活的群先等你确认。",
            "When compacting, the member hands the new draft to CrewDesk to check: every original line must be in the new SPEC or SPEC-归档.md, and lines with constraints must stay in SPEC (moving one requires a reason). The original is snapshotted before writing and can be restored in one click on the Context tab. Assigned at most once a day; in groups that confirm assignments, it waits for you first.",
          )}</p>
          <NumberSetting label={tr("你的消息在唤醒提示里最多放多少字", "Max chars of your message in wake prompts")} value={g.userMessageCap ?? DEFAULT_USER_MESSAGE_CAP} min={0} max={1000000} hint={tr("0 为不限", "0 = no limit")} save={(n) => fire("updateGroup", g.id, { userMessageCap: n })} />
          <p className="hint">{tr(
            "超出上限时保留开头和结尾，中间由成员用 read_history 补读全文。别人的消息仍按原来的长度截短。",
            "Over the limit, the start and end are kept and members read the rest with read_history. Other people's messages are still truncated as before.",
          )}</p>
          <label className="check"><input type="checkbox" checked={!!g.requireFullSpec} onChange={(e) => fire("updateGroup", g.id, { requireFullSpec: e.target.checked })} />
            <span>{tr("强制全文，缺少 SPEC.md 时阻止唤醒", "Always send the full text; block wakes when SPEC.md is missing")}<em className="hint">{tr(
              "每次唤醒都重新读取全文。勾选后，文件缺失、为空或无法读取时停止发送并报错。",
              "Rereads the full text on every wake. When checked, a missing, empty or unreadable file stops sending and reports an error.",
            )}</em></span></label>
          <p className="hint">{tr(
            "设置按群保存，立即生效。不会更改成员权限、派活确认或审批设置。",
            "Settings are saved per group and take effect immediately. They don't change member permissions, assignment confirmation or approval settings.",
          )}</p>
        </>}
    </Modal>}
  </>;
}

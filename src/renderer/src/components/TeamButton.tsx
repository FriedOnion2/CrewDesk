import { specPreview } from "../../../shared/spec.js";
import { useEffect, useState } from "react";
import { WORK_TIME_ZONES, validTimeZone } from "../../../shared/time.js";
import { DEFAULT_AUTO_FRESH_AT, DEFAULT_USER_MESSAGE_CAP, specLimits, type Group, type GroupSnapshot, type PromptReceipt, type TeamNote, type UsageBucket, type UsageReport } from "../../../shared/types.js";
import { NOTE_KINDS, PRIORITIES, coreRules, REASONS } from "../../../shared/team.js";
import { confirmDialog, fire, hub, jumpToRef } from "../actions";
import { useApp } from "../store";
import { fmtTokens, memberName } from "../util";
import { Modal } from "./common";
import { IUsers } from "./icons";

function UsageTable({ rows, keepOrder }: { rows: [string, UsageBucket][]; keepOrder?: boolean }) {
  if (!rows.length) return <p className="hint">暂无记录。完成一轮后自动更新。</p>;
  return <table className="team-table">
    <thead><tr>{["名称", "轮次", "输入", "输出", "缓存读取", "提示字数"].map((v) => <th key={v}>{v}</th>)}</tr></thead>
    <tbody>{(keepOrder ? rows : rows.sort((a, b) => b[1].output - a[1].output)).map(([name, v]) =>
      <tr key={name}><td>{name}</td><td>{v.turns}</td>
        {[v.input, v.output, v.cached, v.promptChars].map((n, i) =>
          <td key={i} title={n < 0 ? "旧版未记录" : n.toLocaleString()}>{n < 0 ? "—" : fmtTokens(n)}</td>)}
      </tr>)}</tbody>
  </table>;
}

const TASK_STATUS: Record<string, string> = {
  todo: "待办", doing: "进行中", blocked: "卡住", review: "待验收", done: "完成", cancelled: "已取消", deleted: "已删除",
};

/** 每轮记录（v0.1.29 起）按任务、按天汇总 */
function TurnLogView({ snap }: { snap: GroupSnapshot }) {
  const [report, setReport] = useState<UsageReport | null>(null);
  const turns = snap.runtimes.map((r) => `${r.turns}/${r.state}`).join(",");
  const taskChanges = snap.tasks.map((t) => t.updatedAt).join(",");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => void hub("usageReport", snap.group.id).then((r) => { if (live) setReport(r); }).catch(() => {}), 150);
    return () => { live = false; clearTimeout(timer); };
  }, [snap.group.id, turns, taskChanges]);
  if (!report) return null;
  if (!report.since) return <>
    <h3>按任务</h3>
    <p className="hint">每轮记一条用量（v0.1.29 起）。还没有记录，完成一轮后自动更新。</p>
  </>;
  const onTasks = report.total.input - report.untasked.input;
  const share = report.total.input ? Math.round((onTasks / report.total.input) * 100) : 0;
  const cell = (v: number, key: string) => <td key={key} title={v.toLocaleString()}>{fmtTokens(v)}</td>;
  return <>
    {!!report.providers?.length && <>
      <h3>按接入 · 累计等待</h3>
      <table className="team-table"><thead><tr>{["接入", "轮次", "失败或超时", "排队", "审批", "输入", "输出"].map((x) => <th key={x}>{x}</th>)}</tr></thead>
        <tbody>{report.providers.map((p) => <tr key={p.provider}><td title={p.provider}>{p.label ?? p.provider}</td><td>{p.turns}</td><td>{p.errors}</td>
          <td>{(p.queueMs / 1000).toFixed(1)} 秒</td><td>{(p.approvalMs / 1000).toFixed(1)} 秒</td>{cell(p.input, "in")}{cell(p.output, "out")}</tr>)}</tbody>
      </table>
      <p className="hint">从本次升级开始记录，按接入 ID 合并同一接入下的站点。排队包括等待写入范围和并发名额。</p>
    </>}
    {report.outcomes && <>
      <h3>执行情况</h3>
      <p>超时 {report.outcomes.timeout} · 失败 {report.outcomes.failed} · 中断 {report.outcomes.interrupted} · 重试 {report.outcomes.retried} · 工具调用 {report.outcomes.tools}</p>
      <p className="hint">仅统计已记录的轮次。按天以结束时间为准，工具数不含群聊工具。</p>
    </>}
    <h3>按任务</h3>
    <p className="hint">
      从 {new Date(report.since).toLocaleString()} 起每轮记一条，共 {report.total.turns} 轮，其中 {report.total.turns - report.untasked.turns} 轮算到了任务上，占输入的 {share}%。
      没有为任务叫醒的轮次，算到这一轮改过状态的任务；都没有时，算到成员手上唯一在做或在验收的任务，记为推断。多次送审可能存在返工。缓存可能已计入输入，口径因接入而异。
    </p>
    {report.tasks.length ? <table className="team-table">
      <thead><tr>{["任务", "状态", "轮次", "输入", "输出", "缓存读取", "送审", "成员"].map((v) => <th key={v}>{v}</th>)}</tr></thead>
      <tbody>{[...report.tasks].sort((a, b) => b.input - a.input).map((t) =>
        <tr key={t.taskId}>
          <td title={t.title}>{t.code} {t.title}</td>
          <td>{TASK_STATUS[t.status] ?? t.status}</td>
          <td title={t.guessed ? `其中 ${t.guessed} 轮是推断的` : undefined}>{t.turns}{t.guessed ? `（推断 ${t.guessed}）` : ""}</td>
          {cell(t.input, "i")}{cell(t.output, "o")}{cell(t.cached, "c")}
          <td>{t.reviews}</td>
          <td>{t.members.join("、")}</td>
        </tr>)}</tbody>
    </table> : <p className="hint">还没有算到任务上的轮次。</p>}
    <h3>按天</h3>
    <UsageTable rows={report.days.map((d) => [d.day, d] as [string, UsageBucket])} keepOrder />
  </>;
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
    <h3>当前成员累计用量</h3>
    <p className="hint">各接入的输入、输出和缓存 Token 按原始口径分列。缓存可能已计入输入，不相加或抵扣。这里不估算费用。</p>
    <UsageTable rows={byMember} />
    <h3>按唤醒原因</h3>
    <p className="hint">以下从升级后开始统计。提示字数仅指群匠构造的提示。{missing > 0 && `其中 ${missing} 轮没有完整用量，合计仅含已上报部分。`}</p>
    <UsageTable rows={[...byReason]} />
    <TurnLogView snap={snap} />
  </>;
}

function MemoryView({ snap, close }: { snap: GroupSnapshot; close: () => void }) {
  const active = useApp((s) => s.activeTopicId);
  const notes = snap.group.teamNotes ?? [];
  const blank = (): TeamNote => ({ id: "", topicId: active ?? undefined, kind: "约定", priority: "P2", text: "", updatedAt: 0 });
  const [draft, set] = useState(blank);
  const [busy, setBusy] = useState(false);
  async function save(remove?: TeamNote) {
    if (remove && !(await confirmDialog({ title: "删除这条团队记忆？", message: "后续唤醒不再带入，已发给成员的历史内容仍会保留。", okText: "删除", danger: true }))) return;
    const old = notes.find((n) => n.id === draft.id);
    if (!remove && old?.priority === "P0" && (draft.priority !== "P0" || draft.topicId !== old.topicId || (old.manualApproval && !draft.manualApproval)) &&
      !(await confirmDialog({ title: "更改核心规则？", message: "原范围可能不再受到这条规则保护。", okText: "确认更改", danger: true }))) return;
    setBusy(true);
    try {
      const next = notes.filter((n) => n.id !== (remove ?? draft).id);
      if (!remove) next.unshift({ ...draft, id: draft.id || crypto.randomUUID() });
      await hub("updateGroup", snap.group.id, { teamNotes: next });
      if (!remove || draft.id === remove.id) set(blank());
    } catch { /* hub 已提示 */ } finally { setBusy(false); }
  }
  return <>
    <p className="hint">只保存你确认的内容。默认限当前话题，填关键词后仅在唤醒原因或触发消息命中时带入。P0 在适用范围内每轮完整带入。其余记忆按 P1 到 P3 共用 1,800 字。</p>
    <div className="team-editor">
      <select aria-label="记忆类型" value={draft.kind} onChange={(e) => set({ ...draft, kind: e.target.value as TeamNote["kind"] })}>
        {NOTE_KINDS.map((k) => <option key={k}>{k}</option>)}
      </select>
      <select aria-label="记忆范围" value={draft.topicId ?? ""} onChange={(e) => set({ ...draft, topicId: e.target.value || undefined })}>
        <option value="">整个群</option>
        {snap.topics.map((t) => <option key={t.id} value={t.id}>仅限 · {t.name}</option>)}
      </select>
      <select aria-label="记忆优先级" value={draft.priority ?? "P2"} onChange={(e) => set({ ...draft, priority: e.target.value as TeamNote["priority"], keyword: e.target.value === "P0" ? undefined : draft.keyword, manualApproval: undefined })}>
        {Object.entries(PRIORITIES).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
      </select>
      {draft.priority === "P0" ? <label className="check"><input type="checkbox" checked={!!draft.manualApproval} onChange={(e) => set({ ...draft, manualApproval: e.target.checked })} />本范围内群匠审批须人工确认</label> : <input aria-label="关键词" maxLength={40} placeholder="关键词（可选）" value={draft.keyword ?? ""} onChange={(e) => set({ ...draft, keyword: e.target.value })} />}
      <input aria-label="来源消息编号" type="number" min={1} placeholder="来源消息编号（可选）" value={draft.source ?? ""} onChange={(e) => set({ ...draft, source: e.target.value ? Number(e.target.value) : undefined })} />
      <textarea aria-label="记忆正文" rows={3} maxLength={400} placeholder="例如：验收前先核对原始数据，保留单位和日期。" value={draft.text} onChange={(e) => set({ ...draft, text: e.target.value })} />
      <div className="team-row"><span className="hint">{notes.length} / 40 条 · {draft.text.length} / 400 字</span>
        {draft.id && <button className="btn sm" onClick={() => set(blank())}>取消编辑</button>}
        <button className="btn sm primary" disabled={!draft.text.trim() || busy} onClick={() => void save()}>{draft.id ? "更新记忆" : "保存记忆"}</button>
      </div>
    </div>
    {notes.map((n) => <article key={n.id}>
      <div className="team-row"><b>{n.priority ?? "P2"} · {n.kind}{n.manualApproval && " · 人工审批"}</b><span className="hint">{n.topicId ? snap.topics.find((t) => t.id === n.topicId)?.name : "整个群"} · {new Date(n.updatedAt).toLocaleDateString()}{n.keyword && " · " + n.keyword}</span>
        {n.source && <button className="link-btn" onClick={() => { close(); void jumpToRef(n.source!); }}>#{n.source}</button>}
        <button className="link-btn" onClick={() => set(n)}>编辑</button>
        <button className="link-btn" disabled={busy} onClick={() => void save(n)}>删除</button>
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
  return <label>群的工作时区　<select aria-label="群的工作时区" value={other ? "__other" : value} onChange={(e) => {
    if (e.target.value === "__other") { setOther(true); return; }
    setOther(false);
    save(e.target.value);
  }}>
    <option value="">跟随本机</option>
    {WORK_TIME_ZONES.map((z) => <option key={z.id} value={z.id}>{z.label}（{z.id}）</option>)}
    <option value="__other">其他…</option>
  </select>{other && <input aria-label="时区名" placeholder="如 Asia/Shanghai" style={{ width: "12em", marginLeft: "0.5em" }} value={custom}
    onChange={(e) => setCustom(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />}</label>;
}

/** 最近一次自动压缩：看压缩前原文、一键还原 */
function CompactionView({ snap }: { snap: GroupSnapshot }) {
  const last = snap.group.lastSpecCompaction;
  const [original, setOriginal] = useState<string>();
  useEffect(() => { setOriginal(undefined); }, [last?.before]);
  if (!last) return null;
  const who = snap.members.find((m) => m.id === last.memberId)?.name ?? "已离群成员";
  const changed = snap.spec.length !== last.afterChars;
  const restore = async () => {
    const ok = await confirmDialog({
      title: "把 SPEC.md 还原到压缩前？",
      message: changed ? "压缩之后 SPEC.md 又改过，还原会丢掉这些改动。SPEC-归档.md 保留不动。" : "SPEC.md 换回压缩前的全文，SPEC-归档.md 保留不动。",
      okText: "还原", danger: changed,
    });
    if (ok) fire("restoreSpec", snap.group.id, changed);
  };
  return <>
    <h3>最近一次压缩 · {last.taskCode}</h3>
    <p>{new Date(last.at).toLocaleString()} · {who} · {last.beforeChars.toLocaleString()} → {last.afterChars.toLocaleString()} 字 · {last.archivedChars.toLocaleString()} 字原文挪进 SPEC-归档.md{last.restoredAt ? ` · 已于 ${new Date(last.restoredAt).toLocaleString()} 还原` : ""}</p>
    {last.rulesMoved?.length ? <details open><summary>挪进归档的 {last.rulesMoved.length} 行约束 · 理由：{last.reason}</summary>
      <pre style={{ whiteSpace: "pre-wrap" }}>{last.rulesMoved.join("\n")}</pre></details> : null}
    <div className="team-row">
      <button className="btn sm" onClick={() => void hub("specSnapshot", snap.group.id, last.before).then(setOriginal).catch(() => {})}>查看压缩前原文</button>
      {!last.restoredAt && <button className="btn sm" disabled={snap.group.frozen} onClick={() => void restore()}>还原到压缩前</button>}
    </div>
    {original !== undefined && <pre style={{ whiteSpace: "pre-wrap", maxHeight: "40vh", overflow: "auto" }}>{original}</pre>}
  </>;
}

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
    <CompactionView snap={snap} />
    <h3>SPEC · {folded ? "已折叠历史" : "全文"}</h3>
    {version && <>
      {saved && !folded && <p className="hint">原文已变化，已改用全文。旧版快照仍可查看。</p>}
      {saved && <details><summary>查看确认时的原文 · {version.slice(0, 12)}</summary><pre style={{ whiteSpace: "pre-wrap" }}>{saved}</pre></details>}
      <button className="btn sm" onClick={() => fire("setSpecFold", snap.group.id, "", false)}>恢复每轮全文</button>
    </>}
    {fold.omitted.length > 0 && !folded && !snap.group.requireFullSpec && <details>
      <summary>核对 {fold.omitted.length} 个历史章节 · 每次可少发 {snap.spec.length - fold.text.length} 字</summary>
      <p className="hint">请确认以下章节没有仍然生效的要求。折叠只影响唤醒提示，磁盘原文不变，成员可以补读。文件变化后自动使用全文。</p>
      <pre style={{ whiteSpace: "pre-wrap" }}>{fold.omitted.join("\n")}</pre>
      <button disabled={snap.group.frozen} className="btn sm" onClick={() => fire("setSpecFold", snap.group.id, snap.spec, true)}>确认折叠这些历史章节</button>
    </details>}
    {!fold.omitted.length && <p className="hint">未找到可折叠的独立历史章节。保留完整 SPEC。</p>}
    <h3>当前话题 · 核心规则 {rules.length} 条</h3>
    {rules.map((n) => <article key={n.id}><p>{n.manualApproval && "【人工审批】"}{n.text}</p></article>)}
    <div className="team-row">
      <select aria-label="预览成员" value={id} onChange={(e) => choose(e.target.value)}>
        {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
      <button className="btn sm" onClick={() => reload(refresh + 1)}>刷新最近一次唤醒</button>
    </div>
    <p className="hint">预览缓存仅在内存中保存。显示群匠交给接入层的提示，不含厂商提示、历史和后续插话。已发出的内容无法收回。</p>
    {receipt ? <>
      <p>{snap.topics.find((t) => t.id === receipt.topicId)?.name} · {new Date(receipt.at).toLocaleString()} · {({ sending: "发送中", completed: "已完成", interrupted: "已中断", failed: "失败" })[receipt.status]}</p>
      <p>P0 {receipt.coreCount} 条{receipt.manualApproval && " · 人工审批"} · SPEC {receipt.specChars} 字 · {receipt.specVersion.slice(0, 12)} · 预算略过普通记忆 {receipt.omittedNotes} 条</p>
      {previous !== (folded ? fold.text : snap.spec) && <p role="status">SPEC 已变化。下次唤醒将重新读取，当前轮不会自动重启。</p>}
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "42vh", overflow: "auto" }}>{receipt.prompt}</pre>
    </> : <p className="hint">暂无可预览的唤醒记录</p>}
  </>;
}

export function TeamButton({ snap }: { snap: GroupSnapshot }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("协作方式");
  const g = snap.group;
  return <>
    <button className="btn sm" aria-label="团队协作" title="团队协作、记忆与用量" onClick={() => setOpen(true)}><IUsers size={14} /><span className="btn-label">协作</span></button>
    {open && <Modal title="团队协作" wide className="team-panel" noAutoFocus onClose={() => setOpen(false)}>
      <div className="team-tabs">{["协作方式", "团队记忆", "上下文", "用量分析"].map((v) =>
        <button className="btn sm" key={v} aria-pressed={tab === v} onClick={() => setTab(v)}>{v}</button>)}</div>
      {tab === "团队记忆" ? <MemoryView snap={snap} close={() => setOpen(false)} /> :
        tab === "上下文" ? <ContextView key={g.id} snap={snap} /> :
        tab === "用量分析" ? <UsageView snap={snap} /> : <>
          <label className="check"><input type="checkbox" checked={!!g.adaptive} onChange={(e) => fire("updateGroup", g.id, { adaptive: e.target.checked })} />
            <span>按问题选择协作方式<em className="hint">有主持人的全员话题中，普通问题、调研和审阅优先交给匹配的只读成员。可写成员只作推荐。复杂任务交给主持人统筹。明确 @、带附件、追加、私聊和讨论沿用原规则。</em></span></label>
          <label className="check"><input type="checkbox" checked={!!g.compactDigest} onChange={(e) => fire("updateGroup", g.id, { compactDigest: e.target.checked })} />
            <span>精简自动批准记录<em className="hint">增量摘要中两条以上自动通过的审批合并为条数提示。待批、拒绝、人工批准和本轮触发记录保留，原文仍可查询。</em></span></label>
          <label>切换接入时的会话策略　<select aria-label="切换接入时的会话策略" value={g.sessionPolicy ?? "smart"} onChange={(e) => fire("updateGroup", g.id, { sessionPolicy: e.target.value as NonNullable<typeof g.sessionPolicy> })}>
            <option value="smart">智能续接（默认）</option><option value="isolated">独立会话</option><option value="fresh">全新会话</option>
          </select></label>
          <p className="hint">智能续接允许新站点接收旧对话。独立会话按站点保存，切回时恢复。全新会话每次换站都重新开始。切到更严格的策略后下轮新开会话。群聊、任务和 SPEC 始终共享。</p>
          <label>上下文超过多少时自动换新会话　<select aria-label="自动换新会话" value={g.autoFreshAt ?? DEFAULT_AUTO_FRESH_AT} onChange={(e) => fire("updateGroup", g.id, { autoFreshAt: Number(e.target.value) })}>
            {[...new Set([0, 50, 60, 70, 80, DEFAULT_AUTO_FRESH_AT, 90, g.autoFreshAt ?? DEFAULT_AUTO_FRESH_AT])].sort((a, b) => a - b).map((v) =>
              <option key={v} value={v}>{v === 0 ? "不自动换" : `${v}%${v === DEFAULT_AUTO_FRESH_AT ? "（默认）" : ""}`}</option>)}
          </select></label>
          <p className="hint">只对报告上下文用量的成员生效（Claude、Codex、API 成员）。过了阈值，这一轮结束后先让它在旧会话里写一份交接摘要（不发到群里），下次叫醒时开新会话，带上摘要和最近的话题消息。每轮读的上下文变小，省 token；代价是换的那次多一问。</p>
          <TimeZoneSetting g={g} />
          <p className="hint">成员约回来的 ⏰ 时间、成员卡上的回来时间都按这个时区显示；每次唤醒时提示里写上这个时区的「现在」和本机时间，成员不用自己换算。</p>
          <label>SPEC.md 超长时　<select aria-label="SPEC 超长时" value={g.specCompact ?? "auto"} onChange={(e) => fire("updateGroup", g.id, { specCompact: e.target.value as NonNullable<Group["specCompact"]> })}>
            <option value="auto">派成员压缩（默认）</option><option value="suggest">只派只读评估</option><option value="off">不处理</option>
          </select></label>
          <NumberSetting label="超过多少字处理" value={specLimits(g).limit} min={2000} max={200000} save={(n) => fire("updateGroup", g.id, { specLimit: n })} />
          <NumberSetting label="压缩目标字数" value={specLimits(g).target} min={1000} max={200000} hint="压不到也不算失败" save={(n) => fire("updateGroup", g.id, { specTarget: n })} />
          <p className="hint">压缩时成员把新稿交给群匠检查：原文每一行要在新 SPEC 或 SPEC-归档.md 里，含约束的行要留在 SPEC 里（挪走须说明理由）。写入前存原文快照，可在「上下文」页一键还原。一天最多派一次，确认派活的群先等你确认。</p>
          <NumberSetting label="你的消息在唤醒提示里最多放多少字" value={g.userMessageCap ?? DEFAULT_USER_MESSAGE_CAP} min={0} max={1000000} hint="0 为不限" save={(n) => fire("updateGroup", g.id, { userMessageCap: n })} />
          <p className="hint">超出上限时保留开头和结尾，中间由成员用 read_history 补读全文。别人的消息仍按原来的长度截短。</p>
          <label className="check"><input type="checkbox" checked={!!g.requireFullSpec} onChange={(e) => fire("updateGroup", g.id, { requireFullSpec: e.target.checked })} />
            <span>强制全文，缺少 SPEC.md 时阻止唤醒<em className="hint">每次唤醒都重新读取全文。勾选后，文件缺失、为空或无法读取时停止发送并报错。</em></span></label>
          <p className="hint">设置按群保存，立即生效。不会更改成员权限、派活确认或审批设置。</p>
        </>}
    </Modal>}
  </>;
}

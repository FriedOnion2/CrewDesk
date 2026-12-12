import { useState } from "react";
import type { GroupSnapshot, TeamNote, UsageBucket } from "../../../shared/types.js";
import { NOTE_KINDS, REASONS } from "../../../shared/team.js";
import { confirmDialog, fire, hub, jumpToRef } from "../actions";
import { useApp } from "../store";
import { fmtTokens, memberName } from "../util";
import { Modal } from "./common";
import { IUsers } from "./icons";

function UsageTable({ rows }: { rows: [string, UsageBucket][] }) {
  if (!rows.length) return <p className="hint">暂无记录。完成一轮后自动更新。</p>;
  return <table className="team-table">
    <thead><tr>{["名称", "轮次", "输入", "输出", "缓存读取", "提示字数"].map((v) => <th key={v}>{v}</th>)}</tr></thead>
    <tbody>{rows.sort((a, b) => b[1].output - a[1].output).map(([name, v]) =>
      <tr key={name}><td>{name}</td><td>{v.turns}</td>
        {[v.input, v.output, v.cached, v.promptChars].map((n, i) =>
          <td key={i} title={n < 0 ? "旧版未记录" : n.toLocaleString()}>{n < 0 ? "—" : fmtTokens(n)}</td>)}
      </tr>)}</tbody>
  </table>;
}

function UsageView({ snap }: { snap: GroupSnapshot }) {
  const byMember: [string, UsageBucket][] = [];
  const byReason = new Map<string, UsageBucket>();
  const byTask = new Map<string, UsageBucket>();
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
    for (const [id, b] of Object.entries(rt.breakdown?.tasks ?? {})) {
      const t = snap.tasks.find((task) => task.id === id);
      merge(byTask, t ? `${t.code} ${t.title}` : id, b);
    }
  }
  const missing = [...byReason.values()].reduce((sum, v) => sum + v.unknown, 0);
  return <>
    <h3>当前成员累计用量</h3>
    <p className="hint">各接入的输入、输出和缓存 Token 按原始口径分列。缓存可能已计入输入，不相加或抵扣。这里不估算费用。</p>
    <UsageTable rows={byMember} />
    <h3>按唤醒原因</h3>
    <p className="hint">以下从升级后开始统计。提示字数仅指群匠构造的提示。{missing > 0 && `其中 ${missing} 轮没有完整用量，合计仅含已上报部分。`}</p>
    <UsageTable rows={[...byReason]} />
    <h3>按任务</h3>
    <p className="hint">只统计直接派活、返工和验收轮次，属于上表中的一部分。</p>
    <UsageTable rows={[...byTask]} />
  </>;
}

function MemoryView({ snap, close }: { snap: GroupSnapshot; close: () => void }) {
  const active = useApp((s) => s.activeTopicId);
  const notes = snap.group.teamNotes ?? [];
  const blank = (): TeamNote => ({ id: "", topicId: active ?? undefined, kind: "约定", text: "", updatedAt: 0 });
  const [draft, set] = useState(blank);
  const [busy, setBusy] = useState(false);
  async function save(remove?: TeamNote) {
    if (remove && !(await confirmDialog({ title: "删除这条团队记忆？", message: "后续唤醒不再带入，已发给成员的历史内容仍会保留。", okText: "删除", danger: true }))) return;
    setBusy(true);
    try {
      const next = notes.filter((n) => n.id !== (remove ?? draft).id);
      if (!remove) next.unshift({ ...draft, id: draft.id || crypto.randomUUID() });
      await hub("updateGroup", snap.group.id, { teamNotes: next });
      if (!remove || draft.id === remove.id) set(blank());
    } catch { /* hub 已提示 */ } finally { setBusy(false); }
  }
  return <>
    <p className="hint">只保存你确认的内容。默认限当前话题，填关键词后仅在唤醒原因或触发消息命中时带入。每轮最多 1,800 字，优先匹配词、当前话题和最近更新。</p>
    <div className="team-editor">
      <select aria-label="记忆类型" value={draft.kind} onChange={(e) => set({ ...draft, kind: e.target.value as TeamNote["kind"] })}>
        {NOTE_KINDS.map((k) => <option key={k}>{k}</option>)}
      </select>
      <select aria-label="记忆范围" value={draft.topicId ?? ""} onChange={(e) => set({ ...draft, topicId: e.target.value || undefined })}>
        <option value="">整个群</option>
        {snap.topics.map((t) => <option key={t.id} value={t.id}>仅限 · {t.name}</option>)}
      </select>
      <input aria-label="关键词" maxLength={40} placeholder="关键词（可选）" value={draft.keyword ?? ""} onChange={(e) => set({ ...draft, keyword: e.target.value })} />
      <input aria-label="来源消息编号" type="number" min={1} placeholder="来源消息编号（可选）" value={draft.source ?? ""} onChange={(e) => set({ ...draft, source: e.target.value ? Number(e.target.value) : undefined })} />
      <textarea aria-label="记忆正文" rows={3} maxLength={400} placeholder="例如：验收前先核对原始数据，保留单位和日期。" value={draft.text} onChange={(e) => set({ ...draft, text: e.target.value })} />
      <div className="team-row"><span className="hint">{notes.length} / 40 条 · {draft.text.length} / 400 字</span>
        {draft.id && <button className="btn sm" onClick={() => set(blank())}>取消编辑</button>}
        <button className="btn sm primary" disabled={!draft.text.trim() || busy} onClick={() => void save()}>{draft.id ? "更新记忆" : "保存记忆"}</button>
      </div>
    </div>
    {notes.map((n) => <article key={n.id}>
      <div className="team-row"><b>{n.kind}</b><span className="hint">{n.topicId ? snap.topics.find((t) => t.id === n.topicId)?.name : "整个群"} · {new Date(n.updatedAt).toLocaleDateString()}{n.keyword && " · " + n.keyword}</span>
        {n.source && <button className="link-btn" onClick={() => { close(); void jumpToRef(n.source!); }}>#{n.source}</button>}
        <button className="link-btn" onClick={() => set(n)}>编辑</button>
        <button className="link-btn" disabled={busy} onClick={() => void save(n)}>删除</button>
      </div><p>{n.text}</p>
    </article>)}
  </>;
}

export function TeamButton({ snap }: { snap: GroupSnapshot }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("协作方式");
  const g = snap.group;
  return <>
    <button className="btn sm" aria-label="团队协作" title="团队协作、记忆与用量" onClick={() => setOpen(true)}><IUsers size={14} /><span className="btn-label">协作</span></button>
    {open && <Modal title="团队协作" wide className="team-panel" noAutoFocus onClose={() => setOpen(false)}>
      <div className="team-tabs">{["协作方式", "团队记忆", "用量分析"].map((v) =>
        <button className="btn sm" key={v} aria-pressed={tab === v} onClick={() => setTab(v)}>{v}</button>)}</div>
      {tab === "团队记忆" ? <MemoryView snap={snap} close={() => setOpen(false)} /> :
        tab === "用量分析" ? <UsageView snap={snap} /> : <>
          <label className="check"><input type="checkbox" checked={!!g.adaptive} onChange={(e) => fire("updateGroup", g.id, { adaptive: e.target.checked })} />
            <span>按问题选择协作方式<em className="hint">有主持人的全员话题中，普通问题、调研和审阅优先交给匹配的只读成员。可写成员只作推荐。复杂任务交给主持人统筹。明确 @、带附件、追加、私聊和讨论沿用原规则。</em></span></label>
          <label className="check"><input type="checkbox" checked={!!g.compactDigest} onChange={(e) => fire("updateGroup", g.id, { compactDigest: e.target.checked })} />
            <span>精简自动批准记录<em className="hint">增量摘要中两条以上自动通过的审批合并为条数提示。待批、拒绝、人工批准和本轮触发记录保留，原文仍可查询。</em></span></label>
          <p className="hint">设置按群保存，立即生效。不会更改成员权限、派活确认或审批设置。</p>
        </>}
    </Modal>}
  </>;
}

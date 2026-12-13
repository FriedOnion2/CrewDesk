import { tr } from "../../../shared/i18n.js";
import { topicLabel } from "../util.js";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ApprovalPayload, GroupEvent, GroupSnapshot, MemberRuntime, MessagePayload, SystemPayload } from "../../../shared/types.js";
import { loadEarlier } from "../actions";
import { useApp, type StreamState } from "../store";
import { cx, fmtDay, fmtFull, fmtHM, initials, providerLabel } from "../util";
import { Avatar, Badge, Skeleton, VendorTag } from "./common";
import { AppendBtn, EvNo, RecallBtn } from "./EvRef";
import { ApprovalCard, ApprovedGroup, ArtifactCard } from "./events/Cards";
import { DiscussionCard } from "./events/DiscussionCard";
import { ActivityStrip, MessageBody, StreamingBody, SystemLine, TailNotes, TaskUpdateLine, typingLabel } from "./events/EventItems";
import { whoOf, type EvCtx } from "./events/shared";
import { IArrowDown, IStar } from "./icons";
import { buildUnits, type Unit as BaseUnit } from "./event-units";

/** 同一作者相隔多久以内算同一组 */
const GROUP_GAP = 5 * 60_000;

type Unit = BaseUnit<StreamState>;

type Row =
  | { t: "block"; key: string; author: string; memberId: string | null; human: boolean; units: Unit[]; at: number }
  | { t: "line"; key: string; ev: GroupEvent }
  | { t: "day"; key: string; label: string };

function unitTime(u: Unit): number {
  return u.t === "ev" ? u.ev.createdAt : u.t === "act" ? u.events[0]!.createdAt : Date.now();
}
/** 这个单元里有哪些事件（搜索跳转用 [data-evs~=id] 找） */
function unitIds(u: Unit): string | undefined {
  if (u.t === "ev") return [u.ev.id, ...(u.notes ?? []).map((n) => n.id)].join(" ");
  if (u.t === "act") return u.events.map((e) => e.id).join(" ");
  return undefined;
}
function unitKey(u: Unit): string {
  return u.t === "ev" ? `e${u.ev.id}` : u.t === "act" ? u.key : `s-${u.s.memberId}`;
}

/**
 * 把事件排成行：
 * - 同一成员一轮里的工作日志/工具调用并成一条「过程」（多人同时干活时各自的过程不会被打散）；
 * - 同一作者、5 分钟内连续的发言并成一组，只显示一次头像和名字；
 * - 系统消息、任务更新、讨论卡、日期分隔单独成行。
 */
/** 例行的系统记录（自动通过、约回来时间）：不单独占一行。旧版本记的自动通过没带标记，按文字认 */
function foldOf(ev: GroupEvent): SystemPayload | undefined {
  if (ev.kind !== "system") return undefined;
  const p = ev.payload as SystemPayload;
  if (p.fold) return p;
  if (/^自动通过 #\d+：/.test(p.text)) return { ...p, fold: "auto-approve" };
  return undefined;
}

function buildRows(events: GroupEvent[], typing: StreamState[]): Row[] {
  const units = buildUnits(events, typing);

  const rows: Row[] = [];
  let block: Extract<Row, { t: "block" }> | null = null;
  let lastDay = "";
  for (const u of units) {
    const fold = u.t === "ev" ? foldOf(u.ev) : undefined;
    // 自动通过：权限卡上已经写了，不再插一行把成员的发言块切断
    if (fold?.fold === "auto-approve") continue;
    // 约回来时间：挂在这位成员正在显示的发言块末尾，成了一行小字
    if (fold?.fold === "schedule" && block && fold.memberId && block.memberId === fold.memberId) {
      block.units.push(u);
      continue;
    }
    const at = unitTime(u);
    const day = new Date(at).toDateString();
    if (day !== lastDay && u.t !== "stream") {
      rows.push({ t: "day", key: `d-${day}`, label: fmtDay(at) });
      lastDay = day;
      block = null;
    }
    if (u.t === "ev" && (u.ev.kind === "system" || u.ev.kind === "task_update" || u.ev.kind === "discussion")) {
      rows.push({ t: "line", key: `e${u.ev.id}`, ev: u.ev });
      block = null;
      continue;
    }
    const memberId = u.t === "ev" ? u.ev.memberId : u.t === "act" ? (u.memberId === "hub" ? null : u.memberId) : u.s.memberId;
    const human = u.t === "ev" && u.ev.memberId === null && u.ev.kind === "message";
    const author = human ? "me" : (memberId ?? "hub");
    if (block && block.author === author && at - block.at < GROUP_GAP) {
      block.units.push(u);
      block.at = Math.max(block.at, at);
      continue;
    }
    block = { t: "block", key: `b-${unitKey(u)}`, author, memberId, human, units: [u], at };
    rows.push(block);
  }
  return rows;
}

/** 已批准（含自动通过）的权限卡默认收起；同一块里连着的几张并成一行 */
const isApproved = (u: Unit) => u.t === "ev" && u.ev.kind === "approval" && (u.ev.payload as ApprovalPayload).decision === "allow";
type Item = { u: Unit; approved?: GroupEvent[]; ids?: string };
function itemsOf(units: Unit[]): Item[] {
  const out: Item[] = [];
  for (const u of units) {
    const last = out[out.length - 1];
    const ev = u.t === "ev" ? u.ev : null;
    if (ev && isApproved(u) && last?.approved) {
      last.approved.push(ev);
      last.ids = `${last.ids} ${unitIds(u)}`;
    } else out.push(ev && isApproved(u) ? { u, approved: [ev], ids: unitIds(u) } : { u, ids: unitIds(u) });
  }
  return out;
}

function UnitBody({ u, ctx, live }: { u: Unit; ctx: EvCtx; live: boolean }) {
  if (u.t === "act") return <ActivityStrip events={u.events} live={live} />;
  if (u.t === "stream") return <StreamingBody view={u.s.view} ctx={ctx} />;
  const ev = u.ev;
  switch (ev.kind) {
    case "message":
      return u.notes?.length ? (
        <>
          <MessageBody ev={ev} ctx={ctx} />
          <TailNotes events={u.notes} />
        </>
      ) : (
        <MessageBody ev={ev} ctx={ctx} />
      );
    case "artifact":
      return <ArtifactCard ev={ev} ctx={ctx} />;
    case "approval":
      return <ApprovalCard ev={ev} ctx={ctx} />;
    case "system":
      return <div className="u-fold-note">{(ev.payload as SystemPayload).text}</div>;
    default:
      return null;
  }
}

const Block = memo(function Block({
  row,
  ctx,
  runtime,
  enterAfter,
}: {
  row: Extract<Row, { t: "block" }>;
  ctx: EvCtx;
  runtime: MemberRuntime | undefined;
  enterAfter: number;
}) {
  const first = row.units[0]!;
  const t0 = unitTime(first);
  const isNew = (u: Unit) => u.t === "stream" || (u.t === "ev" ? u.ev.id : u.events[0]!.id) > enterAfter;
  const live = runtime?.state === "running" || runtime?.state === "starting";

  if (row.human) {
    return (
      <div className="blk me">
        <div className="me-head">
          <time title={fmtFull(t0)}>{fmtHM(t0)}</time>
          <span>{tr("你", "You")}</span>
        </div>
        {row.units.map((u, i) => (
          <div key={unitKey(u)} className={cx("u me-u", isNew(u) && "enter")} data-evs={unitIds(u)}>
            {i > 0 && (
              <time className="hover-time" title={fmtFull(unitTime(u))}>
                {fmtHM(unitTime(u))}
              </time>
            )}
            {u.t === "ev" && (
              <div className="me-meta">
                {u.ev.kind === "message" && !(u.ev.payload as MessagePayload).recalledAt && (
                  <span className="me-acts">
                    <RecallBtn id={u.ev.id} />
                    <AppendBtn id={u.ev.id} />
                  </span>
                )}
                <EvNo id={u.ev.id} />
              </div>
            )}
            <div className="bubble">
              <UnitBody u={u} ctx={ctx} live={false} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const w = whoOf(row.memberId, ctx, "Hub");
  const m = w.member;
  return (
    <div className="blk ai">
      {itemsOf(row.units).map(({ u, approved, ids }, i) => (
        <div key={unitKey(u)} className={cx("u", i === 0 && "first", isNew(u) && "enter", u.t === "stream" && "is-stream")} data-evs={ids}>
          <div className="gut">
            {i === 0 ? (
              m ? (
                <Avatar text={initials(m.name)} color={w.color} providerId={m.providerId} />
              ) : (
                <Avatar text="H" color="var(--ink-3)" />
              )
            ) : (
              u.t !== "stream" && (
                <div className="gut-meta">
                  <time className="hover-time" title={fmtFull(unitTime(u))}>
                    {fmtHM(unitTime(u))}
                  </time>
                  {u.t === "ev" && !approved && <EvNo id={u.ev.id} />}
                </div>
              )
            )}
          </div>
          <div className="body">
            {i === 0 && (
              <div className="head">
                <span className="name">{w.name}</span>
                {m && ctx.hostId === m.id && <IStar size={12} className="star" aria-label={tr("主持人", "Host")} />}
                {m && <VendorTag providerId={m.providerId} label={providerLabel(ctx.providers, m.providerId)} />}
                {m && (
                  <span className="model">
                    {m.model} · {m.effort}
                  </span>
                )}
                {m?.removed && <Badge tone="mute">{tr("已离群", "Left the group")}</Badge>}
                {u.t === "stream" ? (
                  <span className="typing-label">{typingLabel(u.s.view)}</span>
                ) : (
                  <>
                    <time title={fmtFull(t0)}>{fmtHM(t0)}</time>
                    {u.t === "ev" && !approved && <EvNo id={u.ev.id} />}
                  </>
                )}
              </div>
            )}
            {i > 0 && u.t === "stream" && <div className="typing-label solo">{typingLabel(u.s.view)}</div>}
            {approved ? <ApprovedGroup events={approved} ctx={ctx} /> : <UnitBody u={u} ctx={ctx} live={live} />}
          </div>
        </div>
      ))}
    </div>
  );
});

function LineRow({ ev, ctx, enter }: { ev: GroupEvent; ctx: EvCtx; enter: boolean }) {
  let body: ReactNode = null;
  if (ev.kind === "system") body = <SystemLine ev={ev} />;
  else if (ev.kind === "task_update") body = <TaskUpdateLine ev={ev} ctx={ctx} />;
  else if (ev.kind === "discussion") body = <DiscussionCard ev={ev} ctx={ctx} />;
  return (
    <div className={cx("line-row", enter && "enter")} data-evs={String(ev.id)}>
      {body}
    </div>
  );
}

export function StreamSkeleton() {
  return (
    <div className="stream-skel" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className={cx("skel-blk", i === 2 && "me")}>
          {i !== 2 && <Skeleton w={32} h={32} r={8} />}
          <div className="skel-lines">
            {i !== 2 && <Skeleton w={160} h={12} />}
            <Skeleton w={i === 2 ? 260 : "86%"} h={12} />
            {i !== 2 && <Skeleton w={i % 2 ? "64%" : "48%"} h={12} />}
          </div>
        </div>
      ))}
    </div>
  );
}

export function EventStream({ snap, topicId }: { snap: GroupSnapshot; topicId: string }) {
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const streams = useApp((s) => s.streams);
  const hasMore = useApp((s) => s.hasMore[topicId] ?? false);

  const events = useMemo(() => snap.events.filter((e) => e.topicId === topicId), [snap.events, topicId]);
  const typing = useMemo(() => Object.values(streams).filter((s) => s.topicId === topicId), [streams, topicId]);
  const rows = useMemo(() => buildRows(events, typing), [events, typing]);
  // Hub 认的 @ 目标：成员名、接入方式名（id 或显示名）、「所有人」
  const names = useMemo(
    () =>
      [...new Set([...snap.members.map((m) => m.name), ...providers.flatMap((p) => [p.id, p.label]), "所有人"])]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length),
    [snap.members, providers],
  );
  const ctx: EvCtx = useMemo(
    () => ({
      members: snap.members,
      providers,
      roles,
      tasks: snap.tasks,
      names,
      discussions: snap.discussions,
      topics: snap.topics,
      groupId: snap.group.id,
      hostId: snap.group.hostMemberId,
    }),
    [snap.members, providers, roles, snap.tasks, names, snap.discussions, snap.topics, snap.group.id, snap.group.hostMemberId],
  );
  const typingSig = typing.map((t) => `${t.memberId}:${t.view.mode}:${t.view.text.length}:${t.view.process?.length ?? 0}:${t.view.thinking ? 1 : 0}`).join("|");

  // 进来时已经有的事件不做入场动画
  const enterAfter = useRef<number>(events[events.length - 1]?.id ?? 0);

  const ref = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prepend = useRef<{ h: number; top: number } | null>(null);
  const loadingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [newBelow, setNewBelow] = useState(false);
  const lastId = events[events.length - 1]?.id ?? 0;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prepend.current) {
      el.scrollTop = el.scrollHeight - prepend.current.h + prepend.current.top;
      prepend.current = null;
      return;
    }
    if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [rows, typingSig]);

  useEffect(() => {
    if (!atBottom.current && lastId) setNewBelow(true);
  }, [lastId]);

  const more = useCallback(async () => {
    const el = ref.current;
    if (!el || loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setLoading(true);
    prepend.current = { h: el.scrollHeight, top: el.scrollTop };
    const got = await loadEarlier(topicId);
    if (!got) prepend.current = null;
    loadingRef.current = false;
    setLoading(false);
  }, [topicId, hasMore]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (atBottom.current) setNewBelow(false);
    if (el.scrollTop < 40) void more();
  };

  const toBottom = () => {
    const el = ref.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    atBottom.current = true;
    setNewBelow(false);
  };

  const topic = snap.topics.find((t) => t.id === topicId);
  return (
    <div className="stream-wrap">
      <div className="stream" ref={ref} onScroll={onScroll} role="log" aria-live="polite" aria-relevant="additions">
        <div className="stream-col">
          {events.length === 0 && typing.length === 0 ? (
            <div className="topic-empty">
              <div className="topic-empty-mark">#</div>
              <h3>{topic?.discussionId ? tr("讨论马上开始", "The discussion is about to start") : tr(`# ${topic?.name ?? ""} 还没有消息`, `No messages in # ${topicLabel(topic?.name)} yet`)}</h3>
              <p>{topic?.discussionId ? tr("参与者会按轮次在这里发言，你说的话他们下一轮能看到。", "Participants speak here in rounds; they'll see what you say in the next round.") : tr("在下面 @ 一位成员派活，或者输入 / 看看能用的命令。", "@ a member below to assign work, or type / to see the available commands.")}</p>
            </div>
          ) : (
            hasMore && (
              <div className="stream-top">
                <button className="btn sm ghost" disabled={loading} onClick={() => void more()}>
                  {loading ? tr("加载中…", "Loading…") : tr("加载更早的消息", "Load earlier messages")}
                </button>
              </div>
            )
          )}
          {rows.map((r) =>
            r.t === "day" ? (
              <div key={r.key} className="day-div" role="separator">
                <span>{r.label}</span>
              </div>
            ) : r.t === "line" ? (
              <LineRow key={r.key} ev={r.ev} ctx={ctx} enter={r.ev.id > enterAfter.current} />
            ) : (
              <Block key={r.key} row={r} ctx={ctx} runtime={r.memberId ? snap.runtimes.find((x) => x.memberId === r.memberId) : undefined} enterAfter={enterAfter.current} />
            ),
          )}
        </div>
      </div>
      {newBelow && (
        <button className="jump" onClick={toBottom}>
          <IArrowDown size={14} />
          {tr("有新消息", "New messages")}
        </button>
      )}
    </div>
  );
}

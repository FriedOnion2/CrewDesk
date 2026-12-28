// 单一的外部 store：纯函数 reduce + useSyncExternalStore。所有 HubUpdate 都在这里落地。
import { useSyncExternalStore } from "react";
import type { Card, Group, GroupEvent, GroupSnapshot, HubUpdate, MemberRuntime, ProviderView, Role, StreamView } from "../../shared/types.js";
import { eventPreview } from "./util";

export interface Toast {
  id: number;
  text: string;
  level: "error" | "info";
}

export interface ConfirmRequest {
  id: number;
  title: string;
  message: string;
  okText: string;
  cancelText: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

export interface StreamState {
  memberId: string;
  topicId: string;
  view: StreamView;
}

export interface AppState {
  ready: boolean;
  groups: Group[];
  providers: ProviderView[];
  roles: Role[];
  cards: Card[];
  activeGroupId: string | null;
  /** 当前打开的群的快照；切群时先置空，取回后再填 */
  snap: GroupSnapshot | null;
  activeTopicId: string | null;
  /** 当前群里正在打字的成员（key 为 memberId） */
  streams: Record<string, StreamState>;
  /** 某话题可能还有更早的事件（快照或上一页拿满了才为 true） */
  hasMore: Record<string, boolean>;
  /** 群列表里显示的最后一条消息 */
  previews: Record<string, string>;
  unread: Record<string, number>;
  /** 每个群里成员的运行状态（任何群的 runtime 推送都记下，侧栏显示活动指示） */
  live: Record<string, Record<string, MemberRuntime["state"]>>;
  /** 每个群最后一条事件的时间 */
  lastAt: Record<string, number>;
  toasts: Toast[];
  confirm: ConfirmRequest | null;
  /** 手机审批开着（侧栏显示小绿点） */
  remoteOn: boolean;
}

export type Action =
  | { type: "init"; groups: Group[]; providers: ProviderView[]; roles: Role[]; cards: Card[] }
  | { type: "select_group"; groupId: string | null }
  | { type: "snapshot"; snap: GroupSnapshot }
  | { type: "select_topic"; topicId: string }
  | { type: "hub"; u: HubUpdate }
  | { type: "earlier"; topicId: string; events: GroupEvent[]; more: boolean }
  | { type: "spec"; groupId: string; spec: string }
  | { type: "toast"; toast: Toast }
  | { type: "toast_off"; id: number }
  | { type: "confirm"; req: ConfirmRequest | null };

/** Hub 快照里每个话题最多给多少条事件 */
export const SNAPSHOT_LIMIT = 200;
/** 往上翻每页多少条 */
export const EARLIER_PAGE = 100;

export const initialState: AppState = {
  ready: false,
  groups: [],
  providers: [],
  roles: [],
  cards: [],
  activeGroupId: null,
  snap: null,
  activeTopicId: null,
  streams: {},
  hasMore: {},
  previews: {},
  unread: {},
  live: {},
  lastAt: {},
  toasts: [],
  confirm: null,
  remoteOn: false,
};

function upsert<T>(list: T[], item: T, same: (a: T) => boolean): T[] {
  const i = list.findIndex(same);
  if (i < 0) return [...list, item];
  const copy = list.slice();
  copy[i] = item;
  return copy;
}

/** 按 id 升序插入或替换（大多数情况是追加到末尾） */
function putEvent(list: GroupEvent[], ev: GroupEvent): GroupEvent[] {
  const last = list[list.length - 1];
  if (!last || last.id < ev.id) return [...list, ev];
  const i = list.findIndex((e) => e.id === ev.id);
  if (i >= 0) {
    const copy = list.slice();
    copy[i] = ev;
    return copy;
  }
  return [...list, ev].sort((a, b) => a.id - b.id);
}

export function sortTopics<T extends { createdAt: number; id: string }>(topics: T[]): T[] {
  return topics.slice().sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/** HubUpdate 属于哪个群（全局更新返回 null） */
export function updateGroupId(u: HubUpdate): string | null {
  switch (u.type) {
    case "event":
    case "event_patch":
      return u.event.groupId;
    case "features":
    case "stream":
    case "runtime":
      return u.groupId;
    case "group":
      return u.group.id;
    case "member":
      return u.member.groupId;
    case "topic":
      return u.topic.groupId;
    case "task":
      return u.task.groupId;
    case "discussion":
      return u.discussion.groupId;
    case "spec":
      return u.groupId;
    default:
      return null;
  }
}

function applyHub(s: AppState, u: HubUpdate): AppState {
  const snap = s.snap;
  const gid = updateGroupId(u);
  const open = snap !== null && gid !== null && snap.group.id === gid;
  switch (u.type) {
    case "event": {
      const ev = u.event;
      const preview = eventPreview(ev, open ? snap.members : null);
      const previews = preview ? { ...s.previews, [ev.groupId]: preview } : s.previews;
      const lastAt = { ...s.lastAt, [ev.groupId]: Math.max(s.lastAt[ev.groupId] ?? 0, ev.createdAt) };
      if (open) return { ...s, previews, lastAt, snap: { ...snap, events: putEvent(snap.events, ev) } };
      const counts = ev.kind === "message" || ev.kind === "approval";
      const unread = counts && ev.groupId !== s.activeGroupId ? { ...s.unread, [ev.groupId]: (s.unread[ev.groupId] ?? 0) + 1 } : s.unread;
      return { ...s, previews, lastAt, unread };
    }
    case "event_patch": {
      if (!open) return s;
      const i = snap.events.findIndex((e) => e.id === u.event.id);
      if (i < 0) return s; // 还没加载到的旧事件，翻到时会拿到新版本
      const events = snap.events.slice();
      events[i] = u.event;
      return { ...s, snap: { ...snap, events } };
    }
    case "stream": {
      if (!open) return s;
      const streams = { ...s.streams };
      if (u.view === null) delete streams[u.memberId];
      else streams[u.memberId] = { memberId: u.memberId, topicId: u.topicId, view: u.view };
      return { ...s, streams };
    }
    case "runtime": {
      const live = { ...s.live, [u.groupId]: { ...(s.live[u.groupId] ?? {}), [u.runtime.memberId]: u.runtime.state } };
      if (!open) return { ...s, live };
      return { ...s, live, snap: { ...snap, runtimes: upsert(snap.runtimes, u.runtime, (r) => r.memberId === u.runtime.memberId) } };
    }
    case "features":
      return open && snap.features ? {...s,snap:{...snap,features:{...snap.features,...u.features}}} : s;
    case "group": {
      const groups = upsert(s.groups, u.group, (g) => g.id === u.group.id);
      return { ...s, groups, snap: open ? { ...snap, group: u.group } : snap };
    }
    case "member": {
      if (!open) return s;
      return { ...s, snap: { ...snap, members: upsert(snap.members, u.member, (m) => m.id === u.member.id) } };
    }
    case "topic": {
      if (!open) return s;
      return { ...s, snap: { ...snap, topics: sortTopics(upsert(snap.topics, u.topic, (t) => t.id === u.topic.id)) } };
    }
    case "task": {
      if (!open) return s;
      return { ...s, snap: { ...snap, tasks: upsert(snap.tasks, u.task, (t) => t.id === u.task.id) } };
    }
    case "discussion": {
      if (!open) return s;
      return { ...s, snap: { ...snap, discussions: upsert(snap.discussions, u.discussion, (d) => d.id === u.discussion.id) } };
    }
    case "spec":
      if (!open) return s;
      return { ...s, snap: { ...snap, spec: u.spec } };
    case "providers":
      return { ...s, providers: u.providers };
    case "roles":
      return { ...s, roles: u.roles };
    case "cards":
      return { ...s, cards: u.cards };
    case "remote":
      return { ...s, remoteOn: u.status.enabled };
    case "notify":
      // 系统通知由主进程弹，界面不管
      return s;
  }
}

export function reduce(s: AppState, a: Action): AppState {
  switch (a.type) {
    case "init":
      return { ...s, ready: true, groups: a.groups, providers: a.providers, roles: a.roles, cards: a.cards };
    case "select_group":
      return {
        ...s,
        activeGroupId: a.groupId,
        snap: null,
        activeTopicId: null,
        streams: {},
        hasMore: {},
        unread: a.groupId ? { ...s.unread, [a.groupId]: 0 } : s.unread,
      };
    case "snapshot": {
      if (a.snap.group.id !== s.activeGroupId) return s;
      const topics = sortTopics(a.snap.topics);
      const keep = s.activeTopicId && topics.some((t) => t.id === s.activeTopicId);
      const last = a.snap.events[a.snap.events.length - 1];
      const preview = last ? eventPreview(last, a.snap.members) : "";
      // 快照每个话题最多给 SNAPSHOT_LIMIT 条；拿满了才可能还有更早的
      const counts: Record<string, number> = {};
      for (const e of a.snap.events) counts[e.topicId] = (counts[e.topicId] ?? 0) + 1;
      const hasMore: Record<string, boolean> = {};
      for (const t of topics) hasMore[t.id] = (counts[t.id] ?? 0) >= SNAPSHOT_LIMIT;
      const firstNormal = topics.find((t) => !t.discussionId) ?? topics[0];
      return {
        ...s,
        snap: { ...a.snap, topics, discussions: a.snap.discussions ?? [], events: a.snap.events.slice().sort((x, y) => x.id - y.id) },
        groups: upsert(s.groups, a.snap.group, (g) => g.id === a.snap.group.id),
        activeTopicId: keep ? s.activeTopicId : (firstNormal?.id ?? null),
        hasMore,
        previews: preview ? { ...s.previews, [a.snap.group.id]: preview } : s.previews,
        live: { ...s.live, [a.snap.group.id]: Object.fromEntries(a.snap.runtimes.map((r) => [r.memberId, r.state])) },
        lastAt: last ? { ...s.lastAt, [a.snap.group.id]: last.createdAt } : s.lastAt,
      };
    }
    case "spec":
      if (!s.snap || s.snap.group.id !== a.groupId) return s;
      return { ...s, snap: { ...s.snap, spec: a.spec } };
    case "select_topic":
      return { ...s, activeTopicId: a.topicId };
    case "hub":
      return applyHub(s, a.u);
    case "earlier": {
      if (!s.snap) return s;
      let events = s.snap.events;
      for (const ev of a.events) {
        if (!events.some((e) => e.id === ev.id)) events = [...events, ev];
      }
      events = events.slice().sort((x, y) => x.id - y.id);
      return { ...s, snap: { ...s.snap, events }, hasMore: { ...s.hasMore, [a.topicId]: a.more } };
    }
    case "toast":
      return { ...s, toasts: [...s.toasts, a.toast].slice(-4) };
    case "toast_off":
      return { ...s, toasts: s.toasts.filter((t) => t.id !== a.id) };
    case "confirm":
      return { ...s, confirm: a.req };
  }
}

// ---------- 外部 store ----------
let state: AppState = initialState;
const listeners = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function dispatch(a: Action): void {
  const next = reduce(state, a);
  if (next === state) return;
  state = next;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** 选择器必须返回 state 里已有的引用（或原始值），不要在里面新建数组/对象 */
export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

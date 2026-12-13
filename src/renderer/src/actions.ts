// 和 Hub 打交道的异步动作：统一捕获错误弹 toast，必要时把返回值落到 store 里。
import type { GroupEvent, HubApi, HubMethod, HubUpdate, Member, OpenTarget } from "../../shared/types.js";
import { PERMISSION_LABEL } from "../../shared/types.js";
import { bridge } from "./bridge";
import { dispatch, EARLIER_PAGE, getState, updateGroupId } from "./store";
import { errMsg, suggestedTierFor } from "./util";
import { tr } from "../../shared/i18n.js";

let toastSeq = 1;
/** 聊天里点文件：先在应用里预览（ChatView 里的 FilePreviewHost 接这个事件） */
export const PREVIEW_FILE_EVENT = "aiwg:preview-file";
export function previewInApp(groupId: string, path: string, title?: string): void {
  window.dispatchEvent(new CustomEvent(PREVIEW_FILE_EVENT, { detail: { groupId, path, title: title ?? path.split(/[\\/]/).pop() ?? path } }));
}

export function toast(text: string, level: "error" | "info" = "error"): void {
  const id = toastSeq++;
  dispatch({ type: "toast", toast: { id, text, level } });
  window.setTimeout(() => dispatch({ type: "toast_off", id }), level === "error" ? 6000 : 3000);
}

/** 调 Hub；失败时弹 toast 并把错误继续抛出（需要知道成败的地方自己 try/catch） */
export async function hub<M extends HubMethod>(method: M, ...args: Parameters<HubApi[M]>): Promise<Awaited<ReturnType<HubApi[M]>>> {
  try {
    return await bridge.call(method, ...args);
  } catch (e) {
    toast(errMsg(e));
    throw e;
  }
}

/** 调 Hub，不关心结果（失败只弹 toast） */
export function fire<M extends HubMethod>(method: M, ...args: Parameters<HubApi[M]>): void {
  hub(method, ...args).catch(() => {});
}

let confirmSeq = 1;
export function confirmDialog(opts: { title: string; message: string; okText?: string; cancelText?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const prev = getState().confirm;
    prev?.resolve(false);
    dispatch({
      type: "confirm",
      req: {
        id: confirmSeq++,
        title: opts.title,
        message: opts.message,
        okText: opts.okText ?? tr("确定", "OK"),
        cancelText: opts.cancelText ?? tr("取消", "Cancel"),
        danger: opts.danger ?? false,
        resolve: (ok) => {
          dispatch({ type: "confirm", req: null });
          resolve(ok);
        },
      },
    });
  });
}

// ---------- 启动与切群 ----------
let started = false;
/** 切群时，快照取回之前收到的本群更新先攒着，快照落地后重放，免得丢 */
let loadingGroupId: string | null = null;
let pending: HubUpdate[] = [];

function onUpdate(u: HubUpdate) {
  // 窗口在前台时系统通知不弹：成员 @你 的在应用里提示一下（审批等照旧，不弹）
  if (u.type === "notify") {
    if (u.mention && document.hasFocus()) toast(`${u.title}：${u.body}`, "info");
    return;
  }
  if (loadingGroupId !== null && updateGroupId(u) === loadingGroupId) pending.push(u);
  dispatch({ type: "hub", u });
}

export async function init(): Promise<void> {
  if (started) return;
  started = true;
  bridge.onUpdate(onUpdate);
  bridge.onOpen((t) => void openTarget(t));
  try {
    const [groups, providers, roles, cards] = await Promise.all([
      bridge.call("listGroups"),
      bridge.call("listProviders"),
      bridge.call("listRoles"),
      bridge.call("listCards"),
    ]);
    dispatch({ type: "init", groups, providers, roles, cards });
    const first = groups.find((g) => g.status === "active") ?? groups[0];
    if (first) await selectGroup(first.id);
  } catch (e) {
    dispatch({ type: "init", groups: [], providers: [], roles: [], cards: [] });
    toast(tr(`连接 Hub 失败：${errMsg(e)}`, `Couldn't connect to the Hub: ${errMsg(e)}`));
  }
}

export async function selectGroup(groupId: string): Promise<void> {
  if (getState().activeGroupId === groupId && getState().snap) return;
  dispatch({ type: "select_group", groupId });
  loadingGroupId = groupId;
  pending = [];
  try {
    const snap = await bridge.call("getSnapshot", groupId);
    if (getState().activeGroupId !== groupId) return;
    dispatch({ type: "snapshot", snap });
    const replay = pending;
    pending = [];
    loadingGroupId = null;
    for (const u of replay) dispatch({ type: "hub", u });
  } catch (e) {
    if (loadingGroupId === groupId) loadingGroupId = null;
    toast(tr(`打开群失败：${errMsg(e)}`, `Couldn't open the group: ${errMsg(e)}`));
  }
}


const loadingEarlier = new Set<string>();
/** 往上翻：返回是否真的加载了东西 */
export async function loadEarlier(topicId: string): Promise<boolean> {
  const s = getState();
  if (!s.snap || !s.hasMore[topicId] || loadingEarlier.has(topicId)) return false;
  const first = s.snap.events.find((e) => e.topicId === topicId);
  if (!first) return false;
  const groupId = s.snap.group.id;
  loadingEarlier.add(topicId);
  try {
    const events = await bridge.call("loadEarlier", groupId, topicId, first.id, EARLIER_PAGE);
    if (getState().snap?.group.id !== groupId) return false;
    dispatch({ type: "earlier", topicId, events, more: events.length >= EARLIER_PAGE });
    return events.length > 0;
  } catch (e) {
    toast(tr(`加载更早的消息失败：${errMsg(e)}`, `Couldn't load earlier messages: ${errMsg(e)}`));
    return false;
  } finally {
    loadingEarlier.delete(topicId);
  }
}

/**
 * 跳到群里的某条记录（搜索结果用）：切到它的话题，没加载到就往前翻页，滚过去闪一下。
 * 返回是否找到了。
 */
/** 点了系统通知：打开那个群，跳到那条消息 */
export async function openTarget(t: OpenTarget): Promise<void> {
  await selectGroup(t.groupId);
  if (t.topicId && t.eventId !== null) await jumpToEvent({ id: t.eventId, topicId: t.topicId, groupId: t.groupId });
  else if (t.topicId) dispatch({ type: "select_topic", topicId: t.topicId });
}

export async function jumpToEvent(ev: Pick<GroupEvent, "id" | "topicId" | "groupId">): Promise<boolean> {
  dispatch({ type: "select_topic", topicId: ev.topicId });
  for (let i = 0; i < 80; i++) {
    const s = getState();
    if (!s.snap || s.snap.group.id !== ev.groupId) return false;
    if (s.snap.events.some((e) => e.id === ev.id) || !s.hasMore[ev.topicId]) break;
    if (!(await loadEarlier(ev.topicId))) break;
  }
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const el = document.querySelector<HTMLElement>(`[data-evs~="${ev.id}"]`);
    if (!el) continue;
    el.scrollIntoView({ block: "center" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 2200);
    return true;
  }
  toast(tr(`界面上找不到 #${ev.id}`, `Can't find #${ev.id} on screen`), "info");
  return false;
}

/** 点了消息里的「#1443」：在当前群里找到那一条跳过去（没加载的话问 Hub 它在哪个话题） */
export async function jumpToRef(id: number): Promise<void> {
  const s = getState();
  if (!s.snap) return;
  const groupId = s.snap.group.id;
  const local = s.snap.events.find((e) => e.id === id);
  if (local) {
    await jumpToEvent(local);
    return;
  }
  let hit: GroupEvent | undefined;
  try {
    hit = (await hub("searchEvents", groupId, `#${id}`, { limit: 1 })).find((e) => e.id === id);
  } catch {
    return;
  }
  if (hit) await jumpToEvent(hit);
  else toast(tr(`这个群里没有 #${id}`, `No #${id} in this group`), "info");
}

/** 把 Hub 返回的新版事件直接落地（不等推送） */
export function patchEventLocally(ev: GroupEvent): void {
  dispatch({ type: "hub", u: { type: "event_patch", event: ev } });
}

/**
 * 改成员配置。需要提权时 Hub 什么都不改、返回 needsConfirm；
 * 这里弹确认框，同意后带 confirmEscalation 用同一个 patch 再调一次。
 * 返回最终的成员；失败或你取消时返回 null（取消时没有东西要回滚）。
 */
export async function updateMemberWithConfirm(
  member: Member,
  patch: Parameters<HubApi["updateMember"]>[1],
  opts: { applyNow?: boolean } = {},
): Promise<Member | null> {
  try {
    const r = await hub("updateMember", member.id, patch, { applyNow: opts.applyNow });
    if (!r.needsConfirm) {
      dispatch({ type: "hub", u: { type: "member", member: r.member } });
      return r.member;
    }
    const { roles } = getState();
    const target = patch.permissionTier ?? (patch.roleIds ? suggestedTierFor(roles, patch.roleIds) : undefined);
    const cur = PERMISSION_LABEL[member.permissionTier];
    const ok = await confirmDialog({
      title: tr("需要提高权限", "Higher permission needed"),
      message: target
        ? tr(
            `${member.name} 的新配置需要「${PERMISSION_LABEL[target]}」权限，比现在的「${cur}」高。确定提权并保存吗？\n取消的话什么都不会改。`,
            `${member.name}'s new settings need the "${PERMISSION_LABEL[target]}" permission, higher than the current "${cur}". Raise the permission and save?\nIf you cancel, nothing changes.`,
          )
        : tr(
            `${member.name} 的新配置需要比现在的「${cur}」更高的权限。确定提权并保存吗？\n取消的话什么都不会改。`,
            `${member.name}'s new settings need a higher permission than the current "${cur}". Raise the permission and save?\nIf you cancel, nothing changes.`,
          ),
      okText: tr("提权并保存", "Raise and save"),
      cancelText: tr("取消", "Cancel"),
      danger: true,
    });
    if (!ok) {
      toast(tr(`没有修改 ${member.name}`, `${member.name} was not changed`), "info");
      return null;
    }
    const r2 = await hub("updateMember", member.id, patch, { applyNow: opts.applyNow, confirmEscalation: true });
    dispatch({ type: "hub", u: { type: "member", member: r2.member } });
    return r2.member;
  } catch {
    return null;
  }
}

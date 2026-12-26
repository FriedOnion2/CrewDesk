import type { WakeRequest } from "./runner.js";

/** All event ids represented by a queued wake. */
export function wakeTriggerIds(req: WakeRequest): number[] {
  return req.triggerIds ?? (req.triggerEventId !== null ? [req.triggerEventId] : []);
}

export function isPlainMessageWake(req: WakeRequest): boolean {
  return req.kind === "message" && req.triggerEventId !== null && !req.onDone && !req.quiet && !req.beforeTurn;
}

function isHostNotification(req: WakeRequest): boolean {
  return (req.kind === "host_task" || req.kind === "host_collect") && !req.onDone && !req.beforeTurn && !req.quiet;
}

export function queuedHostNotification(queue: WakeRequest[], topicId: string, rootId: number | null) {
  return queue.find(q => isHostNotification(q) && q.topicId === topicId && q.rootId === rootId);
}

/** Preserve queued user order and the resume slot reserved by Runner. */
function insertWake(queue: WakeRequest[], req: WakeRequest): void {
  if (req.userDirected && isPlainMessageWake(req)) {
    const index = queue.findIndex(q => !q.userDirected && q.kind !== "resume");
    if (index >= 0) {
      queue.splice(index, 0, req);
      return;
    }
  }
  queue.push(req);
}

export type QueueWakeResult = "queued" | "merged" | "duplicate";

/** Keep unseen ids even when a deferred batch overlaps an active or queued wake. */
export function enqueueWake(queue: WakeRequest[], incoming: WakeRequest, active?: WakeRequest, preparing = false): QueueWakeResult {
  const ids = wakeTriggerIds(incoming);
  if (ids.length) {
    const seen = new Set(active ? wakeTriggerIds(active) : []);
    for (const q of queue) for (const id of wakeTriggerIds(q)) seen.add(id);
    const fresh = [...new Set(ids)].filter(id => !seen.has(id));
    if (!fresh.length) return "duplicate";
    if (fresh.length !== ids.length) {
      incoming.triggerIds = fresh;
      incoming.triggerEventId = fresh.at(-1)!;
    }
  }

  const host = isHostNotification(incoming);
  // A runner may spend minutes waiting for a provider slot. A frozen prompt must never be mutated.
  const candidates = preparing && active ? [active, ...queue] : queue;
  const same = host ? queuedHostNotification(candidates, incoming.topicId, incoming.rootId)
    : isPlainMessageWake(incoming) ? candidates.find(q => isPlainMessageWake(q) &&
      q.topicId === incoming.topicId && q.rootId === incoming.rootId) : undefined;
  if (!same) {
    insertWake(queue, incoming);
    return "queued";
  }

  if (incoming.userDirected && !same.userDirected && !host) {
    same.userDirected = true;
    if (same !== active) {
      queue.splice(queue.indexOf(same), 1);
      insertWake(queue, same);
    }
  }
  same.triggerIds = [...wakeTriggerIds(same), ...wakeTriggerIds(incoming)];
  same.hops = Math.max(same.hops, incoming.hops);
  same.reason += (host ? "\n" : "\n另外：") + incoming.reason;
  if (host) {
    if (incoming.hostGuidance) same.hostGuidance = [...new Set([...(same.hostGuidance ?? []), ...incoming.hostGuidance])];
    if (incoming.kind === "host_task") same.kind = "host_task";
    same.triggerEventId = same.triggerIds.at(-1) ?? null;
  }
  return "merged";
}

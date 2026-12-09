// 把事件流切成「单元」：发言单独一个；同一成员一轮里的工作日志 / 工具调用并成一条「过程」。
// 纯函数，不依赖 React，方便单测。
import type { GroupEvent, WorklogPayload } from "../../../shared/types.js";

/** notes：挂在这条发言下面的收尾备注（这一轮最后没发出去的回答，见 SPEC P1-4b） */
export type Unit<S = never> =
  | { t: "ev"; ev: GroupEvent; notes?: GroupEvent[] }
  | { t: "act"; key: string; memberId: string; events: GroupEvent[] }
  | { t: "stream"; s: S };

function isTail(ev: GroupEvent): boolean {
  return ev.kind === "worklog" && (ev.payload as WorklogPayload).tail === true;
}

export function buildUnits<S>(events: GroupEvent[], typing: S[] = []): Unit<S>[] {
  const units: Unit<S>[] = [];
  const openAct = new Map<string, { u: Extract<Unit<S>, { t: "act" }>; rootId: number | null }>();
  for (const ev of events) {
    if (ev.kind === "worklog" || ev.kind === "tool_call") {
      const mid = ev.memberId ?? "hub";
      const cur = openAct.get(mid);
      if (cur && cur.rootId === ev.rootId) {
        cur.u.events.push(ev);
        continue;
      }
      const u: Extract<Unit<S>, { t: "act" }> = { t: "act", key: `a${ev.id}`, memberId: mid, events: [ev] };
      // 一轮收尾时没发出去的最后回答（SPEC P1-4、P1-4b）：不按时间排到后面，也不单独成一条「过程」，
      // 挂在这个成员同一条消息链里最近那条发言下面做「收尾备注」；她这一轮只有过程没发言，就并进那条过程
      if (isTail(ev) && ev.memberId) {
        let at = -1;
        for (let i = units.length - 1; i >= 0; i--) {
          const x = units[i]!;
          if (x.t === "ev" && x.ev.memberId === ev.memberId && x.ev.rootId === ev.rootId && x.ev.kind === "message") {
            at = i;
            break;
          }
          if (x.t === "act" && x.memberId === ev.memberId && x.events[0]!.rootId === ev.rootId) {
            at = i;
            break;
          }
        }
        if (at >= 0) {
          const x = units[at]!;
          if (x.t === "act") x.events.push(ev);
          else if (x.t === "ev") (x.notes ??= []).push(ev);
          continue;
        }
      }
      units.push(u);
      openAct.set(mid, { u, rootId: ev.rootId });
      continue;
    }
    if (ev.memberId === null && ev.kind === "message") openAct.clear();
    else if (ev.memberId !== null) openAct.delete(ev.memberId);
    units.push({ t: "ev", ev });
  }
  for (const s of typing) units.push({ t: "stream", s });
  return units;
}

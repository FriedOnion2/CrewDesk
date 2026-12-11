// 消息编号：每条发言旁边的「#1443」，和成员文字里提到的「#1443」引用
import { fire, jumpToRef } from "../actions";
import { insertIntoComposer } from "./FilesPanel";

/** 发言旁的编号：成员说「#1443」指的就是它；点一下把编号插进输入框，方便你引用 */
export function EvNo({ id }: { id: number }) {
  return (
    <button
      type="button"
      className="ev-no"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => insertIntoComposer(`#${id} `)}
      title={`这条是 #${id}：成员说「#${id}」指的就是它。点一下把编号插进输入框`}
    >
      #{id}
    </button>
  );
}

/** 输入框监听这个事件，进入「追加到某条消息」模式 */
export const APPEND_EVENT = "aiwg:append-to";
export function appendToMessage(id: number): void {
  window.dispatchEvent(new CustomEvent(APPEND_EVENT, { detail: id }));
}

/** 你发过的消息旁的「追加」：补一句给当初这条消息叫醒的成员，还在干的直接塞进它这一轮 */
export function AppendBtn({ id }: { id: number }) {
  return (
    <button
      type="button"
      className="ev-append"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => appendToMessage(id)}
      title={`给 #${id} 追加补充：还在干的成员直接塞进它这一轮，干完的重新叫醒（输入框为空时按 ↑ 也行）`}
    >
      追加
    </button>
  );
}

/** 你发过的消息旁的「撤回」：排队等它的成员不再跑，正在干的收到「别再按它做」 */
export function RecallBtn({ id }: { id: number }) {
  return (
    <button
      type="button"
      className="ev-append"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => fire("recallMessage", id)}
      title={`撤回 #${id}：排队等它的成员不再跑，正在按它干活的成员收到「别再按它做」；已经回复过的不受影响。原文可以重新编辑`}
    >
      撤回
    </button>
  );
}

/** 正文里的「#1443」：点了跳到那一条 */
export function EvRefLink({ id }: { id: number }) {
  return (
    <button type="button" className="ev-ref" onClick={() => void jumpToRef(id)} title={`跳到 #${id}`}>
      #{id}
    </button>
  );
}

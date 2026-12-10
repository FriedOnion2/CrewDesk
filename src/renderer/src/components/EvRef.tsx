// 消息编号：每条发言旁边的「#1443」，和成员文字里提到的「#1443」引用
import { jumpToRef } from "../actions";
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

/** 正文里的「#1443」：点了跳到那一条 */
export function EvRefLink({ id }: { id: number }) {
  return (
    <button type="button" className="ev-ref" onClick={() => void jumpToRef(id)} title={`跳到 #${id}`}>
      #{id}
    </button>
  );
}

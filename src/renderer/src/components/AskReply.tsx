// 成员 @你 时的快速回复：它给的选项是按钮，点一下就在原话题里替你回一句并 @ 回它；也可以直接写一句。
import { useState } from "react";
import { hub } from "../actions";
import { cx } from "../util";

export function AskReply({
  eventId,
  options,
  answered,
  withInput,
  onDone,
}: {
  eventId: number;
  options?: string[];
  /** 已经回过了：显示回了什么，不再给按钮 */
  answered?: string;
  /** 下面带一个输入框（「等你处理」里用） */
  withInput?: boolean;
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  if (answered) {
    return (
      <div className="ask-reply done" title="你已经回了这条">
        你回了：{answered}
      </div>
    );
  }
  const send = async (answer: string) => {
    if (!answer.trim() || busy) return;
    setBusy(true);
    try {
      await hub("answerUser", eventId, answer.trim());
      setText("");
      onDone?.();
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };
  if (!options?.length && !withInput) return null;
  return (
    <div className="ask-reply">
      {options && options.length > 0 && (
        <div className="ask-opts">
          {options.map((o, i) => (
            <button
              key={i}
              className={cx("btn xs ask-opt", /（推荐）|\(推荐\)/.test(o) && "rec")}
              disabled={busy}
              title="点一下就在原话题里替你回这个选项，并 @ 回提问的成员"
              onClick={() => void send(`选 ${i + 1}：${o}`)}
            >
              <span className="ask-no">{i + 1}</span>
              {o}
            </button>
          ))}
        </div>
      )}
      {withInput && (
        <form
          className="ask-input"
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={options?.length ? "都不合适？直接写你的意见" : "直接在这里回它"}
            disabled={busy}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <button className="btn xs primary" type="submit" disabled={busy || !text.trim()}>
            回复
          </button>
        </form>
      )}
    </div>
  );
}

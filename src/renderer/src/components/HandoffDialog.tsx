// 交接：把一个成员手上的任务交给另一个成员。可以自己写交接说明，也可以先叫它自己写。
import { useState } from "react";
import { TASK_STATUS_LABEL } from "../util.js";
import type { GroupSnapshot, Member } from "../../../shared/types.js";
import { getLang, tr } from "../../../shared/i18n.js";
import { hub, toast } from "../actions";
import { cx } from "../util";
import { Modal } from "./common";

export function HandoffDialog({ from, snap, onClose }: { from: Member; snap: GroupSnapshot; onClose: () => void }) {
  const others = snap.members.filter((m) => !m.removed && m.id !== from.id);
  const open = snap.tasks.filter((t) => t.ownerId === from.id && t.status !== "done" && !t.proposed && !t.cancelled && !t.waitingForDeps && !(t.reviewerId && t.status === "review"));
  const [toId, setToId] = useState(others[0]?.id ?? "");
  const [picked, setPicked] = useState<Set<string>>(new Set(open.map((t) => t.id)));
  const [askFrom, setAskFrom] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const to = others.find((m) => m.id === toId);
  const rt = snap.runtimes.find((r) => r.memberId === from.id);
  const running = rt?.state === "running";
  const isGit = snap.group.useGit !== false;
  const carry = isGit && from.permissionTier !== "readonly";

  const submit = async () => {
    if (!to) return;
    setBusy(true);
    try {
      await hub("handOff", {
        fromId: from.id,
        toId: to.id,
        taskIds: [...picked],
        ...(askFrom ? { askFrom: true } : { note }),
      });
      toast(
        askFrom
          ? tr(`已请 ${from.name} 写交接说明，写好就交给 ${to.name}`, `Asked ${from.name} to write handoff notes; they go to ${to.name} when done`)
          : tr(`已交接给 ${to.name}`, `Handed off to ${to.name}`),
        "info",
      );
      onClose();
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };

  const problem = open.some((t) => picked.has(t.id) && t.reviewerId === toId)
    ? tr("不能交给这个任务的验收人", "Can't hand off to the task's reviewer")
    : !to
      ? tr("群里没有别的成员可以接手", "No other member in the group can take over")
      : open.length > 0 && picked.size === 0
        ? tr("至少选一个任务", "Pick at least one task")
        : null;

  return (
    <Modal
      title={tr(`${from.name} 交接`, `Hand off from ${from.name}`)}
      subtitle={tr(
        "把它手上的任务交给另一个成员：任务改派，交接说明和它最近的发言一起带过去。",
        "Pass its tasks to another member. The tasks are reassigned, and the handoff notes go along with its recent messages.",
      )}
      onClose={onClose}
      footer={
        <>
          <span className={cx("hint grow", problem && "foot-err")}>{problem ?? ""}</span>
          <button className="btn" onClick={onClose}>
            {tr("取消", "Cancel")}
          </button>
          <button className="btn primary" disabled={!!problem || busy} onClick={() => void submit()}>
            {busy
              ? tr("交接中…", "Handing off…")
              : askFrom
                ? tr(`请 ${from.name} 写交接说明`, `Ask ${from.name} for handoff notes`)
                : tr(`交给 ${to?.name ?? "…"}`, `Hand off to ${to?.name ?? "…"}`)}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{tr("交给谁", "Hand off to")}</span>
        <select value={toId} onChange={(e) => setToId(e.target.value)}>
          {others.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.permissionTier === "readonly" ? tr("（只读）", " (read-only)") : ""}
            </option>
          ))}
        </select>
        {carry && to && (
          <em className="hint">
            {to.permissionTier === "readonly"
              ? tr(
                  `${to.name} 是只读成员：${from.name} 分支上的改动不会合给它，它只能看 diff 卡。`,
                  `${to.name} is a read-only member: changes on ${from.name}'s branch won't be merged into its workspace; it can only see the diff cards.`,
                )
              : tr(
                  `${to.name} 开工前，${from.name} 分支上还没合并的改动会先合进 ${to.name} 的分支；有冲突就放弃合并并在群里说明。`,
                  `Before ${to.name} starts, unmerged changes on ${from.name}'s branch are merged into ${to.name}'s branch. If there's a conflict, the merge is dropped and explained in the group.`,
                )}
          </em>
        )}
      </label>

      <div className="field">
        <span>{tr("交接哪些任务", "Tasks to hand off")}</span>
        {open.length === 0 ? (
          <em className="hint">{tr(`${from.name} 手上没有进行中的任务，只交接说明和上下文。`, `${from.name} has no tasks in progress; only the notes and context are handed off.`)}</em>
        ) : (
          <div className="handoff-tasks">
            {open.map((t) => (
              <label key={t.id} className="check">
                <input
                  type="checkbox"
                  checked={picked.has(t.id)}
                  onChange={(e) =>
                    setPicked((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(t.id);
                      else n.delete(t.id);
                      return n;
                    })
                  }
                />
                <span>
                  {t.code}
                  {tr(`「${t.title}」`, ` “${t.title}” `)}
                  <span className="muted">· {getLang() === "en" ? TASK_STATUS_LABEL[t.status] : t.status}</span>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="field">
        <span>{tr("交接说明", "Handoff notes")}</span>
        <div className="handoff-mode">
          <label className="check">
            <input type="radio" name="handoff-mode" checked={askFrom} onChange={() => setAskFrom(true)} />
            <span>
              {tr(`先请 ${from.name} 自己写（推荐）`, `Ask ${from.name} to write them (recommended)`)}
              <em className="hint">
                {tr(
                  `它被叫醒一轮，写清楚做到哪、还差什么、改过哪些文件，写好后自动交接。会花一轮的额度${running ? "；它正在干活，会排在这一轮之后" : ""}。`,
                  `It's woken for one turn to write down where it got to, what's left and which files it changed; the handoff happens automatically once that's done. Costs one turn of quota${running ? "; it's busy now, so this queues after the current turn" : ""}.`,
                )}
              </em>
            </span>
          </label>
          <label className="check">
            <input type="radio" name="handoff-mode" checked={!askFrom} onChange={() => setAskFrom(false)} />
            <span>
              {tr("我来写，马上交接", "I'll write them; hand off now")}
              <em className="hint">
                {tr("适合它卡住了、出错了或上下文快满了。", "Good when it's stuck, erroring, or its context is nearly full.")}
                {running ? tr(`它正在干活，这一轮会先被打断。`, " It's busy now, so the current turn will be interrupted first.") : ""}
              </em>
            </span>
          </label>
        </div>
        {!askFrom && (
          <textarea
            rows={4}
            value={note}
            placeholder={tr(
              `告诉 ${to?.name ?? "接手的人"}：做到哪了、接下来做什么、要注意什么（可以不写，它会看群聊记录）`,
              `Tell ${to?.name ?? "the new owner"} where things stand, what's next and what to watch out for (optional; it will read the group chat)`,
            )}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </div>
    </Modal>
  );
}

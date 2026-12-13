// 讨论模式：发起对话框、讨论话题顶部的进度条、状态徽标。
import { useState } from "react";
import { topicLabel } from "../util.js";
import type { Discussion, DiscussionStatus, GroupSnapshot, Topic } from "../../../shared/types.js";
import { plural, tr } from "../../../shared/i18n.js";
import { fire, hub } from "../actions";
import { dispatch } from "../store";
import { cx, initials, memberColor } from "../util";
import { Avatar, Badge, Modal, Segmented, type Tone } from "./common";
import { ICheck, IDiscuss, IStar, IStop } from "./icons";

export const DISCUSSION_STATUS_LABEL: Record<DiscussionStatus, string> = {
  running: tr("进行中", "In progress"),
  concluding: tr("写结论中", "Writing conclusion"),
  done: tr("已结束", "Ended"),
  stopped: tr("已叫停", "Stopped"),
};
const STATUS_TONE: Record<DiscussionStatus, Tone> = {
  running: "accent",
  concluding: "info",
  done: "ok",
  stopped: "mute",
};
export const ORDER_LABEL: Record<Discussion["order"], string> = { round: tr("轮流发言", "Taking turns"), free: tr("同时发言", "All at once") };

export function DiscussionStatusBadge({ status }: { status: DiscussionStatus }) {
  return (
    <Badge tone={STATUS_TONE[status]} dot={isLive(status)}>
      {DISCUSSION_STATUS_LABEL[status]}
    </Badge>
  );
}

export function isLive(status: DiscussionStatus): boolean {
  return status === "running" || status === "concluding";
}

function progressText(round: number, maxRounds: number): string {
  return round > 0
    ? tr(`第 ${Math.min(round, maxRounds)} / ${maxRounds} 轮`, `Round ${Math.min(round, maxRounds)} / ${maxRounds}`)
    : tr(`共 ${maxRounds} 轮，尚未开始`, `${plural(maxRounds, "round")}, not started yet`);
}

/** 有共识提前收场：正常结束但没跑满轮数 */
export function endedEarly(v: { status: DiscussionStatus; round: number; maxRounds: number }): boolean {
  return v.status === "done" && v.round > 0 && v.round < v.maxRounds;
}

/** 进度文字；提前收场时换成「第 r 轮达成共识，提前收场」 */
export function discussionProgress(v: { status: DiscussionStatus; round: number; maxRounds: number }): string {
  return endedEarly(v) ? tr(`第 ${v.round} 轮达成共识，提前收场`, `Consensus in round ${v.round}, ended early`) : progressText(v.round, v.maxRounds);
}

/** 分格的轮次进度：已完成的实心，进行中的那一格闪动 */
export function RoundMeter({ round, maxRounds, status }: { round: number; maxRounds: number; status: DiscussionStatus }) {
  const early = endedEarly({ status, round, maxRounds });
  return (
    <span className={cx("rounds", status)} aria-hidden="true">
      {Array.from({ length: maxRounds }, (_, i) => {
        const n = i + 1;
        const cls = n < round || (n === round && status !== "running") ? "done" : n === round && status === "running" ? "cur" : early ? "skip" : undefined;
        return <i key={i} className={cls} />;
      })}
    </span>
  );
}

/** 讨论话题顶部的细条：问题、轮次、状态、叫停 */
export function DiscussionBar({ snap, topic }: { snap: GroupSnapshot; topic: Topic }) {
  const d = snap.discussions.find((x) => x.id === topic.discussionId);
  if (!d) return null;
  const parent = snap.topics.find((t) => t.id === d.parentTopicId);
  const host = snap.members.find((m) => m.id === snap.group.hostMemberId);
  return (
    <div className="disc-bar">
      <span className="disc-bar-ico">
        <IDiscuss />
      </span>
      <div className="disc-bar-main">
        <div className="disc-q" title={d.question}>
          {d.question}
        </div>
        <div className="disc-bar-sub">
          <RoundMeter round={d.round} maxRounds={d.maxRounds} status={d.status} />
          <span className={cx(endedEarly(d) && "early")}>{discussionProgress(d)}</span>
          <span>· {ORDER_LABEL[d.order]}</span>
          {d.earlyStop && host && <span>{tr("· 有共识提前收场", "· Ends early on consensus")}</span>}
        </div>
      </div>
      <DiscussionStatusBadge status={d.status} />
      {isLive(d.status) && (
        <button className="btn sm danger-ghost" onClick={() => fire("stopDiscussion", d.id)}>
          <IStop size={14} />
          {tr("叫停", "Stop")}
        </button>
      )}
      {parent && (
        <button className="btn sm ghost" onClick={() => dispatch({ type: "select_topic", topicId: parent.id })} title={tr("讨论卡和结论在这个话题里", "The discussion card and conclusion are in this topic")}>
          {tr("回到 # ", "Back to # ")}{topicLabel(parent.name)}
        </button>
      )}
    </div>
  );
}

export function StartDiscussionDialog({
  snap,
  topic,
  initialQuestion,
  onClose,
}: {
  snap: GroupSnapshot;
  topic: Topic;
  initialQuestion: string;
  onClose: () => void;
}) {
  const active = snap.members.filter((m) => !m.removed).sort((a, b) => a.createdAt - b.createdAt);
  const host = active.find((m) => m.id === snap.group.hostMemberId) ?? null;
  const [question, setQuestion] = useState(initialQuestion);
  const [picked, setPicked] = useState<string[]>(active.map((m) => m.id));
  const [rounds, setRounds] = useState(3);
  const [order, setOrder] = useState<Discussion["order"]>("round");
  const [earlyStop, setEarlyStop] = useState(true);
  const [busy, setBusy] = useState(false);

  // 在讨论话题里发起时，讨论卡放回那场讨论的上级话题
  const parentTopicId = topic.discussionId ? (snap.discussions.find((d) => d.id === topic.discussionId)?.parentTopicId ?? topic.id) : topic.id;
  const parentName = topicLabel(snap.topics.find((t) => t.id === parentTopicId)?.name ?? topic.name);
  const problem = !question.trim() ? tr("请写下要讨论的问题", "Write the question to discuss") : picked.length === 0 ? tr("至少选一位参与者", "Pick at least one participant") : null;

  const submit = async () => {
    if (problem) return;
    setBusy(true);
    try {
      const d = await hub("startDiscussion", snap.group.id, {
        parentTopicId,
        question: question.trim(),
        memberIds: active.filter((m) => picked.includes(m.id)).map((m) => m.id),
        maxRounds: rounds,
        order,
        earlyStop: host !== null && earlyStop,
      });
      dispatch({ type: "hub", u: { type: "discussion", discussion: d } });
      dispatch({ type: "select_topic", topicId: d.topicId });
      onClose();
    } catch {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={tr("发起讨论", "Start a discussion")}
      subtitle={tr(
        `几位成员围着一个问题多轮讨论，主持人写结论卡，你采纳才写进 SPEC。讨论卡放在 # ${parentName}。`,
        `Several members discuss one question over multiple rounds. The host writes a conclusion card, which goes into SPEC only if you adopt it. The discussion card goes in # ${parentName}.`,
      )}
      onClose={onClose}
      footer={
        <>
          {problem && <span className="foot-err">{problem}</span>}
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            {tr("取消", "Cancel")}
          </button>
          <button className="btn primary" disabled={busy || problem !== null} onClick={() => void submit()}>
            {busy ? tr("发起中…", "Starting…") : tr("开始讨论", "Start discussion")}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="label">{tr("问题", "Question")}</span>
        <textarea
          rows={3}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={tr("如：同步用轮询还是推送？", "e.g. Should sync use polling or push?")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
          }}
        />
      </label>
      <div className="field">
        <span className="label">{tr("参与者", "Participants")}</span>
        <div className="chips">
          {active.map((m) => {
            const on = picked.includes(m.id);
            return (
              <label key={m.id} className={cx("chip", on && "on")}>
                <input type="checkbox" checked={on} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} />
                <Avatar text={initials(m.name)} color={memberColor(m, snap.members)} size={20} />
                {m.name}
                {m.id === host?.id && <IStar size={12} className="star" />}
                <span className="chip-check">{on && <ICheck size={12} />}</span>
              </label>
            );
          })}
        </div>
        <em className="hint">
          {host
            ? tr(`主持人 ${host.name} 也参与发言，讨论结束后由它写结论。`, `The host, ${host.name}, also takes part and writes the conclusion when the discussion ends.`)
            : tr("这个群没有主持人：讨论结束后不会生成结论。", "This group has no host, so no conclusion will be written when the discussion ends.")}
        </em>
      </div>
      <div className="field-row">
        <div className="field">
          <span className="label">{tr("轮数", "Rounds")}</span>
          <Segmented
            label={tr("轮数", "Rounds")}
            value={rounds}
            onChange={setRounds}
            options={Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))}
          />
        </div>
        <div className="field">
          <span className="label">{tr("发言顺序", "Speaking order")}</span>
          <Segmented
            label={tr("发言顺序", "Speaking order")}
            value={order}
            onChange={setOrder}
            options={[
              { value: "round", label: tr("轮流", "In turn"), title: tr("每轮每人依次说一次，后说的能看到前面的", "Each round, everyone speaks once in order; later speakers see earlier replies") },
              { value: "free", label: tr("同时", "Together"), title: tr("每轮所有人同时说", "Each round, everyone speaks at the same time") },
            ]}
          />
        </div>
      </div>
      <label className={cx("check", !host && "disabled")}>
        <input type="checkbox" checked={host !== null && earlyStop} disabled={!host} onChange={(e) => setEarlyStop(e.target.checked)} />
        <span>
          {tr("有共识就提前收场", "End early on consensus")}
          <em className="hint">{tr("每轮结束请主持人判断一次，省额度；没有主持人时不起作用", "The host checks after each round, saving quota. Has no effect without a host.")}</em>
        </span>
      </label>
      <p className="hint">{tr("会新开一个讨论话题。你在讨论话题里说的话不会唤醒成员，参与者下一轮会看到。", "This opens a new discussion topic. What you say there won't wake members; participants see it in the next round.")}</p>
    </Modal>
  );
}

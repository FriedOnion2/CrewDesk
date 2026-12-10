import { useState } from "react";
import type { DiscussionPayload, GroupEvent } from "../../../../shared/types.js";
import { fire, hub } from "../../actions";
import { dispatch } from "../../store";
import { cx, fmtFull, fmtHM, initials, memberColor } from "../../util";
import { Avatar } from "../common";
import { discussionProgress, DiscussionStatusBadge, endedEarly, isLive, ORDER_LABEL, RoundMeter } from "../Discussion";
import { ICheck, IDiscuss, IStop } from "../icons";
import { FileLinkScope } from "../FileLinks";
import { Markdown } from "../Markdown";
import type { EvCtx } from "./shared";

/** 讨论卡：进度和结论都更新在这张卡上（event_patch），同时以 store 里的 Discussion 为准 */
export function DiscussionCard({ ev, ctx }: { ev: GroupEvent; ctx: EvCtx }) {
  const p = ev.payload as DiscussionPayload;
  const d = ctx.discussions.find((x) => x.id === p.discussionId);
  const v = d ?? p;
  const [busy, setBusy] = useState(false);
  const topicExists = ctx.topics.some((t) => t.id === p.topicId);
  const live = isLive(v.status);
  // 讨论话题末尾那张：按钮改成回上级话题
  const inDiscussion = ev.topicId === p.topicId;
  const parent = d ? ctx.topics.find((t) => t.id === d.parentTopicId) : undefined;

  const adopt = async () => {
    setBusy(true);
    try {
      await hub("adoptConclusion", p.discussionId);
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="disc-row">
      <div className={cx("card disc-card", `disc-${v.status}`)}>
        <div className="card-head">
          <span className="card-ico">
            <IDiscuss />
          </span>
          <div className="card-head-main">
            <div className="card-kicker">
              讨论 · {ORDER_LABEL[p.order]}
              <time title={fmtFull(ev.createdAt)}> · {fmtHM(ev.createdAt)} 发起</time>
            </div>
            <div className="card-title big pre-line">{v.question}</div>
          </div>
          <DiscussionStatusBadge status={v.status} />
        </div>
        <div className="disc-meta">
          <div className="disc-people">
            {v.memberIds.map((id) => {
              const m = ctx.members.find((x) => x.id === id);
              return (
                <span key={id} className="disc-person" title={m?.name ?? id}>
                  <Avatar text={initials(m?.name ?? "?")} color={m ? memberColor(m, ctx.members) : "#5f6670"} size={20} />
                  {m?.name ?? "未知成员"}
                </span>
              );
            })}
          </div>
          <div className="disc-progress">
            <RoundMeter round={v.round} maxRounds={v.maxRounds} status={v.status} />
            <span className={cx("disc-prog-text", endedEarly(v) && "early")}>{discussionProgress(v)}</span>
          </div>
        </div>
        {v.conclusion !== null ? (
          <div className="disc-conclusion">
            <div className="disc-conc-label">主持人结论</div>
            <FileLinkScope groupId={ctx.groupId} memberId={null}>
              <Markdown text={v.conclusion} names={ctx.names} />
            </FileLinkScope>
          </div>
        ) : v.status === "concluding" ? (
          <div className="disc-note">主持人正在写结论…</div>
        ) : v.status === "done" ? (
          <div className="disc-note">没有主持人，未生成结论</div>
        ) : v.status === "stopped" ? (
          <div className="disc-note">讨论已叫停，未生成结论</div>
        ) : null}
        <div className="card-foot">
          {inDiscussion ? (
            parent && (
              <button className="btn sm ghost" onClick={() => dispatch({ type: "select_topic", topicId: parent.id })}>
                ← 回到 # {parent.name}
              </button>
            )
          ) : (
            <button
              className="btn sm ghost"
              disabled={!topicExists}
              title={topicExists ? "到讨论话题里看每一轮发言" : "讨论话题还没加载到"}
              onClick={() => dispatch({ type: "select_topic", topicId: p.topicId })}
            >
              打开讨论 →
            </button>
          )}
          <div className="btns">
            {live && (
              <button className="btn sm danger-ghost" onClick={() => fire("stopDiscussion", p.discussionId)}>
                <IStop size={14} />
                叫停
              </button>
            )}
            {v.conclusion !== null &&
              (v.adoptedAt !== null ? (
                <span className="state-line ok" title={fmtFull(v.adoptedAt)}>
                  <ICheck size={14} />
                  已写进 SPEC.md · {fmtHM(v.adoptedAt)}
                </span>
              ) : (
                <button className="btn sm primary" disabled={busy} onClick={() => void adopt()}>
                  {busy ? "写入中…" : "采纳进 SPEC"}
                </button>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}

import { useState, useEffect } from "react";
import type { GroupSnapshot, BackgroundJob } from "../../../shared/types.js";
import { tr } from "../../../shared/i18n.js";
import { confirmDialog, hub } from "../actions";

export function BackgroundPanel({
  snap,
  topicId,
}: {
  snap: GroupSnapshot;
  topicId: string;
}) {
  const groupId = snap.group.id,
    topic = snap.topics.find((t) => t.id === topicId);
  const members = snap.members.filter(
    (m) => !m.removed && (!topic?.memberIds || topic.memberIds.includes(m.id)),
  );
  const [jobs, setJobs] = useState<BackgroundJob[]>([]);
  const [shown, setShown] = useState(false),
    [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(""),
    [exe, setExe] = useState(""),
    [args, setArgs] = useState(""),
    [minutes, setMinutes] = useState(60),
    [member, setMember] = useState(""),
    [note, setNote] = useState("");
  const [log, setLog] = useState<{ id: string; text: string }>();
  async function refresh() {
    setJobs(
      (await hub("backgroundJobs", groupId)).filter(
        (j) => j.topicId === topicId,
      ),
    );
  }
  useEffect(() => {
    let closed = false;
    async function pull() {
      try {
        const list = await hub("backgroundJobs", groupId);
        if (!closed) setJobs(list.filter((j) => j.topicId === topicId));
      } catch {
        closed = true;
      }
    }
    void pull();
    const timer = setInterval(
      () => {
        if (!closed) void pull();
      },
      shown ? 2500 : 12000,
    );
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [groupId, topicId, shown]);
  async function start() {
    setBusy(true);
    try {
      await hub("startBackground", groupId, {
        topicId,
        title,
        exe: exe.trim(),
        args: args ? args.split(/\r?\n/) : [],
        minutes,
        memberId: member || undefined,
        note,
      });
      setTitle("");
      setArgs("");
      setNote("");
      await refresh();
    } catch {
    } finally {
      setBusy(false);
    }
  }
  async function stop(j: BackgroundJob) {
    if (
      !(await confirmDialog({
        title: j.watch
          ? tr("取消监听？", "Cancel watch?")
          : tr("停止计算？", "Stop job?"),
        message: j.watch
          ? tr("不会停止外部程序。", "The external program will keep running.")
          : tr(
              "将尝试结束该进程及其子进程，未保存的内容可能丢失。",
              "Attempts to stop the process tree. Unsaved work may be lost.",
            ),
        danger: true,
      }))
    )
      return;
    try {
      await hub("stopBackground", groupId, j.id);
      await refresh();
    } catch {}
  }
  const labels = {
    running: tr("运行中", "Running"),
    stopping: tr("停止中", "Stopping"),
    success: tr("正常退出", "Exited"),
    failed: tr("失败", "Failed"),
    timeout: tr("超时", "Timed out"),
    cancelled: tr("已取消", "Cancelled"),
    unknown: tr("状态未知，先查进程", "Unknown, check process"),
    marked: tr("标记齐全", "Markers ready"),
  };
  return (
    <details
      className="background-jobs"
      onToggle={(e) => setShown(e.currentTarget.open)}
    >
      <summary>
        {tr("后台计算 · 当前话题", "Background · this topic")} (
        {jobs.filter((j) => !j.ended).length})
      </summary>
      <div style={{ display: "grid", gap: 6, minWidth: 0 }}>
        <p className="hint">
          {tr(
            "在群目录运行。退出群匠后继续，无需保留 AI 会话。参数每行一项，不加外层引号，不填密钥。",
            "Runs in the group root, even after CrewDesk exits. One argument per line, without surrounding quotes or secrets.",
          )}
        </p>
        <input
          value={title}
          maxLength={100}
          placeholder={tr("任务名", "Job title")}
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          value={exe}
          placeholder={tr("程序绝对路径 (.exe)", "Absolute executable path")}
          onChange={(e) => setExe(e.target.value)}
        />
        <textarea
          value={args}
          rows={3}
          placeholder={tr("参数，每行一项", "Arguments, one per line")}
          onChange={(e) => setArgs(e.target.value)}
        />
        <label>
          {tr("时限（分钟）", "Limit (minutes)")}{" "}
          <input
            type="number"
            min={1}
            max={10080}
            style={{ width: 82 }}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          />
        </label>
        <select value={member} onChange={(e) => setMember(e.target.value)}>
          <option value="">{tr("仅记录，不唤醒 AI", "Record only")}</option>
          {members.map((m) => (
            <option value={m.id} key={m.id}>
              {tr("完成时通知 ", "Notify ") + m.name}
            </option>
          ))}
        </select>
        {member && (
          <textarea
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
            placeholder={tr("完成后要核对什么？", "What should be checked?")}
          />
        )}
        <button
          className="btn xs"
          disabled={!title.trim() || !exe.trim() || busy || snap.group.frozen}
          onClick={start}
        >
          {tr("确认并启动", "Review and start")}
        </button>
        {jobs.map((j) => (
          <div
            key={j.id}
            style={{
              overflowWrap: "anywhere",
              borderTop: "1px solid currentColor",
              paddingTop: 6,
            }}
          >
            <b>{j.title}</b> · {labels[j.status]}{" "}
            {j.code != null ? "exit " + j.code : ""}
            <p className="hint">
              {j.id.slice(0, 8)} ·{" "}
              {Math.max(
                0,
                Math.round(((j.ended ?? Date.now()) - j.started) / 1000),
              )}
              s · {new Date(j.started).toLocaleString()}
            </p>
            {j.watch && (
              <p className="hint">
                {j.watch.join(", ")} {j.failFile}
              </p>
            )}
            {!j.ended && (
              <button
                className="btn xs"
                disabled={j.status === "stopping"}
                onClick={() => stop(j)}
              >
                {j.watch ? tr("取消监听", "Cancel watch") : tr("停止", "Stop")}
              </button>
            )}
            {!j.watch && (
              <button
                className="btn xs"
                onClick={() =>
                  void hub("backgroundLog", groupId, j.id)
                    .then((text) => setLog({ id: j.id, text }))
                    .catch(() => {})
                }
              >
                {tr("查看日志末尾", "Log tail")}
              </button>
            )}
            {log?.id === j.id && (
              <>
                <button className="link-btn" onClick={() => setLog(undefined)}>
                  {tr("收起", "Hide")}
                </button>
                <pre
                  style={{
                    maxHeight: 220,
                    whiteSpace: "pre-wrap",
                    overflow: "auto",
                  }}
                >
                  {log.text || tr("暂无输出", "No output yet")}
                </pre>
              </>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

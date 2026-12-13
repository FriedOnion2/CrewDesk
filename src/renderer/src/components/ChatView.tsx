import { TeamButton } from "./TeamButton";
import { Fragment, useEffect, useRef, useState } from "react";
import type { DispatchMode, GroupSnapshot, Topic } from "../../../shared/types.js";
import { DISPATCH_LABEL, specLimits } from "../../../shared/types.js";
import { confirmDialog, fire, hub } from "../actions";
import { dispatch, useApp } from "../store";
import { cx, initials, memberColor, shortPath } from "../util";
import { Avatar, Badge, Modal } from "./common";
import { Composer } from "./Composer";
import { DiscussionBar, isLive, StartDiscussionDialog } from "./Discussion";
import { EventStream } from "./EventStream";
import { FilePreviewHost } from "./FilesPanel";
import { InboxButton } from "./Inbox";
import { SearchButton } from "./Search";
import { IArchive, IChevronDown, IChevronLeft, IChevronRight, IDiscuss, IFolder, IGear, IHash, IPin, IPlus, IRail, ISnow, IStop, IUsers } from "./icons";
import { Markdown } from "./Markdown";

export function ChatView({ snap, railOpen, onToggleRail }: { snap: GroupSnapshot; railOpen: boolean; onToggleRail: () => void }) {
  const topicId = useApp((s) => s.activeTopicId);
  const topic = snap.topics.find((t) => t.id === topicId) ?? null;
  /** 发起讨论对话框：null 关闭，字符串是预填的问题 */
  const [discuss, setDiscuss] = useState<string | null>(null);
  return (
    <section className="chat">
      <ChatHeader snap={snap} onDiscuss={topic ? () => setDiscuss("") : undefined} railOpen={railOpen} onToggleRail={onToggleRail} />
      <TopicTabs snap={snap} activeId={topicId} />
      <FilePreviewHost groupId={snap.group.id} />
      {snap.group.frozen && (
        <div className="frozen-bar" role="status">
          <ISnow size={14} />
          <span>
            <b>已急停，群已冻结。</b>不会唤醒任何成员；你仍然可以发消息，解除冻结后再派活。
          </span>
          <button className="btn sm" onClick={() => fire("unfreeze", snap.group.id)}>
            解除冻结
          </button>
        </div>
      )}
      {topic?.discussionId ? <DiscussionBar snap={snap} topic={topic} /> : <PinnedBar goal={snap.group.goal} spec={snap.spec} limit={specLimits(snap.group).limit} />}
      {topic ? (
        <>
          <EventStream key={topic.id} snap={snap} topicId={topic.id} />
          <Composer key={`c-${topic.id}`} snap={snap} topic={topic} onDiscuss={(q) => setDiscuss(q)} />
        </>
      ) : (
        <div className="center-note">{snap.topics.length ? "话题加载中…" : "这个群还没有话题"}</div>
      )}
      {topic && discuss !== null && <StartDiscussionDialog snap={snap} topic={topic} initialQuestion={discuss} onClose={() => setDiscuss(null)} />}
    </section>
  );
}

/** 和 Hub 的默认一致：新 worktree 从项目目录复制 .env 一类文件 */
const DEFAULT_COPY = [".env", ".env.*"];

function GroupSettings({ snap, onArchive }: { snap: GroupSnapshot; onArchive?: () => void }) {
  const g = snap.group;
  const [open, setOpen] = useState(false);
  const [hop, setHop] = useState(String(g.hopLimit));
  const [timeout, setTimeoutMin] = useState(String(g.turnTimeoutMin));
  const [wakeHost, setWakeHost] = useState(g.wakeHostOnTaskDone ?? false);
  const [coordinate, setCoordinate] = useState(!!g.coordinateWrites);
  const [collect, setCollect] = useState(g.hostCollect !== false);
  const [autoApprove, setAutoApprove] = useState(g.autoApprove ?? false);
  const [notify, setNotify] = useState(g.notify !== false);
  const [copy, setCopy] = useState((g.worktreeCopy ?? DEFAULT_COPY).join(", "));
  const [setup, setSetup] = useState(g.worktreeSetup ?? "");
  const [busy, setBusy] = useState(false);
  const usesGit = g.useGit !== false;
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setHop(String(g.hopLimit));
    setTimeoutMin(String(g.turnTimeoutMin));
    setWakeHost(g.wakeHostOnTaskDone ?? false);
    setCoordinate(!!g.coordinateWrites);
    setCollect(g.hostCollect !== false);
    setAutoApprove(g.autoApprove ?? false);
    setNotify(g.notify !== false);
    setCopy((g.worktreeCopy ?? DEFAULT_COPY).join(", "));
    setSetup(g.worktreeSetup ?? "");
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    box.current?.querySelector<HTMLInputElement>(".popover input")?.focus();
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, g.hopLimit, g.turnTimeoutMin, g.wakeHostOnTaskDone, g.hostCollect, g.coordinateWrites, g.autoApprove, g.notify, g.worktreeCopy, g.worktreeSetup]);

  const hopN = Number(hop);
  const toN = Number(timeout);
  const problem = !Number.isInteger(hopN) || hopN < 0 || hopN > 10 ? "跳数上限是 0–10 的整数" : !Number.isFinite(toN) || toN < 1 || toN > 240 ? "单轮超时是 1–240 分钟" : null;

  const save = async () => {
    if (problem) return;
    if (autoApprove && !g.autoApprove) {
      const ok = await confirmDialog({
        title: "打开「全部审批自动通过」？",
        message:
          "打开后，写代码成员要跑的命令、联网、你装的外部工具，以及它们用 request_approval 申请的事，除 P0 要求人工确认的范围外，都由 Hub 直接批准。成员可能删文件、装依赖、改工作目录以外的东西。每次自动通过都会在群里留一条记录；只读成员的请求仍然等你点；急停会立刻关掉它。只在你信任这些成员、项目有备份时打开。",
        okText: "我了解，打开",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await hub("updateGroup", g.id, {
        hopLimit: hopN,
        turnTimeoutMin: toN,
        wakeHostOnTaskDone: wakeHost,
        hostCollect: collect,
        coordinateWrites: coordinate,
        autoApprove,
        notify,
        ...(usesGit ? { worktreeCopy: copy.split(/[,，\s]+/).filter(Boolean), worktreeSetup: setup } : {}),
      });
      setOpen(false);
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pop-anchor" ref={box}>
      <button className={cx("icon-btn", open && "on")} onClick={() => setOpen((o) => !o)} title="群设置" aria-label="群设置" aria-expanded={open}>
        <IGear />
      </button>
      {open && (
        <div className="popover group-settings" role="dialog" aria-label="群设置">
          <div className="popover-title">群设置</div>
          <label className="field">
            <span className="label">@ 跳数上限</span>
            <div className="input-suffix">
              <input type="number" min={0} max={10} step={1} value={hop} onChange={(e) => setHop(e.target.value)} />
              <span>跳</span>
            </div>
            <em className="hint">你 @ 成员算第 1 跳。设成 3 时：你 @ 主持人 → 主持人 @ 实现者 → 实现者 @ 主持人汇报都能叫醒，再往下 @ 先不叫醒，等链上安静 90 秒后补叫一次（同一条链同一个人只补一次）；你随时手动 @ 会开一条新链。0 表示只有你的 @ 能叫醒人。</em>
          </label>
          <label className="field">
            <span className="label">单轮超时</span>
            <div className="input-suffix">
              <input type="number" min={1} max={240} step={1} value={timeout} onChange={(e) => setTimeoutMin(e.target.value)} />
              <span>分钟</span>
            </div>
            <em className="hint">成员连续这么久没出字、没调工具才打断；跑着的长命令不算没动静。一直在干活的一轮最多跑 3 倍时长。</em>
          </label>
          <label className="check">
            <input type="checkbox" checked={wakeHost} onChange={(e) => setWakeHost(e.target.checked)} />
            <span>
              成员完成或卡住任务时叫醒主持人
              <em className="hint">每条消息链最多叫醒 3 次，防止来回循环{g.hostMemberId ? "" : "；现在没有主持人，设了主持人才起作用"}。</em>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={collect} onChange={(e) => setCollect(e.target.checked)} />
            <span>
              主持人 @ 的成员都回复后，把回复交回主持人
              <em className="hint">成员不用再 @ 主持人，主持人自己接着推进；有人 30 分钟没回就先交已有的。每条消息链最多 6 次，你一说话就重新算。</em>
            </span>
          </label>
          {g.useGit === false && (
            <label className="check">
              <input type="checkbox" checked={coordinate} onChange={(e) => setCoordinate(e.target.checked)} />
              <span>协调共享目录写入
                <em className="hint">从下一轮起，负责范围可能重叠的写入成员排队，未指定范围按整个目录算。只读成员照常并行。按声明范围协调，无法限制外部程序改文件。</em>
              </span>
            </label>
          )}
          <label className={cx("check", autoApprove && "danger")}>
            <input type="checkbox" checked={autoApprove} disabled={g.frozen && !g.autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} />
            <span>
              全部审批自动通过（危险）
              <em className="hint">
                管的是成员自己的权限请求（命令、联网、外部工具）和它们的 request_approval，每次留记录；P0 要求人工确认时仍需审批；只读成员不放行；急停时自动关掉。「派活方式」里的派活确认是另一回事，不受影响。
              </em>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            <span>
              桌面通知
              <em className="hint">群匠不在前台时，有审批要点、diff 等合并、任务完成或卡住、出错时弹系统通知，点通知回到那条消息。</em>
            </span>
          </label>
          {usesGit && (
            <>
              <label className="field">
                <span className="label">新工作区复制这些文件</span>
                <input value={copy} onChange={(e) => setCopy(e.target.value)} placeholder=".env, .env.*" spellCheck={false} />
                <em className="hint">写代码成员的 worktree 是从 git 拉出来的，没进 git 的文件（.env 之类）不会跟过去。这里列的会在新建时从项目目录复制一份，.env 里的 PORT 换成成员自己的端口。逗号分隔，最后一段可以用 *。</em>
              </label>
              <label className="field">
                <span className="label">新工作区准备命令</span>
                <input value={setup} onChange={(e) => setSetup(e.target.value)} placeholder="比如 npm install（留空不跑）" spellCheck={false} />
                <em className="hint">新建 worktree 后在里面跑一次，最多等 10 分钟，结果会发到群里。</em>
              </label>
            </>
          )}
          {problem && <div className="field-err">{problem}</div>}
          <div className="popover-foot">
            {usesGit && g.status === "active" && (
              <button
                className="btn sm"
                onClick={() => {
                  setOpen(false);
                  fire("cleanupWorktrees", g.id);
                }}
                title="删掉没在用、改动都已合并的 worktree（分支保留，下次叫醒时重建），给磁盘腾地方"
              >
                清理工作区
              </button>
            )}
            {onArchive && (
              <button
                className="btn sm danger-ghost"
                onClick={() => {
                  setOpen(false);
                  onArchive();
                }}
                title="停掉所有成员、清理 worktree；聊天记录和产物保留"
              >
                <IArchive size={14} />
                归档群
              </button>
            )}
            <span className="grow" />
            <button className="btn sm" onClick={() => setOpen(false)}>
              取消
            </button>
            <button className="btn sm primary" disabled={busy || problem !== null} onClick={() => void save()}>
              保存
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ChatHeader({ snap, onDiscuss, railOpen, onToggleRail }: { snap: GroupSnapshot; onDiscuss?: () => void; railOpen: boolean; onToggleRail: () => void }) {
  const g = snap.group;
  const members = snap.members.filter((m) => !m.removed).sort((a, b) => a.createdAt - b.createdAt);
  const running = snap.runtimes.filter((r) => r.state === "running" && members.some((m) => m.id === r.memberId)).length;
  const archive = async () => {
    const ok = await confirmDialog({
      title: "归档这个群？",
      message: `归档会停掉「${g.name}」所有成员的进程、清理 worktree，聊天记录和产物会保留。`,
      okText: "归档",
      danger: true,
    });
    if (ok) fire("archiveGroup", g.id);
  };
  // 急停不弹确认：要的就是快；冻结可以随时解除
  const stop = () => fire("emergencyStop", g.id);
  return (
    <header className="chead">
      <div className="chead-title">
        <div className="chead-name">
          <h1>{g.name}</h1>
          {g.status === "archived" && <Badge tone="mute">已归档</Badge>}
          {g.frozen && (
            <Badge tone="bad" dot>
              已冻结
            </Badge>
          )}
          {g.autoApprove && !g.frozen && (
            <Badge tone="warn" title="写代码成员的审批由 Hub 自动通过，群设置里可以关掉；急停也会关掉">
              审批自动通过{g.teamNotes?.some((n) => n.manualApproval) && "（P0 除外）"}
            </Badge>
          )}
        </div>
        <div className="chead-sub">
          <span className="chead-path mono" title={g.rootDir}>
            <IFolder size={12} />
            <span className="chead-path-text">{shortPath(g.rootDir)}</span>
          </span>
          <span className="sep" />
          <button className="facepile" onClick={railOpen ? undefined : onToggleRail} title={members.map((m) => m.name).join("、")} tabIndex={railOpen ? -1 : 0}>
            {members.slice(0, 5).map((m) => (
              <Avatar key={m.id} text={initials(m.name)} color={memberColor(m, snap.members)} size={16} />
            ))}
            <span>
              {members.length} 位成员{running > 0 && <em className="live-count"> · {running} 位在干活</em>}
            </span>
          </button>
        </div>
      </div>
      <div className="chead-actions">
        <label className="mode-select" title="派活方式">
          <span>派活</span>
          <select value={g.dispatchMode} onChange={(e) => fire("updateGroup", g.id, { dispatchMode: e.target.value as DispatchMode })}>
            {(Object.keys(DISPATCH_LABEL) as DispatchMode[]).map((k) => (
              <option key={k} value={k}>
                {DISPATCH_LABEL[k]}
              </option>
            ))}
          </select>
          <IChevronDown size={14} />
        </label>
        {onDiscuss && (
          <button className="btn sm" onClick={onDiscuss} title="几个成员围着一个问题多轮讨论，主持人写结论">
            <IDiscuss size={14} />
            <span className="btn-label">发起讨论</span>
          </button>
        )}
        <TeamButton key={g.id} snap={snap} />
        <InboxButton snap={snap} />
        <SearchButton snap={snap} />
        <span className="vsep" />
        <GroupSettings snap={snap} onArchive={g.status === "active" ? () => void archive() : undefined} />
        <button className={cx("icon-btn", railOpen && "on")} onClick={onToggleRail} title={railOpen ? "收起成员栏" : "展开成员栏"} aria-label="成员栏" aria-pressed={railOpen}>
          <IRail />
        </button>
        <span className="vsep" />
        <button className="btn sm estop" onClick={stop} disabled={g.frozen} title="立刻打断所有成员并冻结本群（可随时解除）">
          <IStop size={14} />
          {g.frozen ? "已急停" : "急停"}
        </button>
      </div>
    </header>
  );
}

function TopicTabs({ snap, activeId }: { snap: GroupSnapshot; activeId: string | null }) {
  const [creating, setCreating] = useState(false);
  const [inviting, setInviting] = useState(false);
  const streams = useApp((s) => s.streams);
  const busyTopics = new Set(Object.values(streams).map((s) => s.topicId));
  // 普通话题在前，讨论话题在后；各自按创建时间
  const normal = snap.topics.filter((t) => !t.discussionId);
  const discs = snap.topics.filter((t) => t.discussionId);
  const active = snap.topics.find((t) => t.id === activeId);
  const canInvite = !!active?.memberIds && !active.discussionId && snap.members.some((m) => !m.removed && !active.memberIds!.includes(m.id));
  // 话题多了会超出宽度：滚轮横向滚动、两端箭头、切换时把当前话题滚进可见区
  const navRef = useRef<HTMLElement>(null);
  const [edge, setEdge] = useState({ l: false, r: false });
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const measure = () => {
      const l = el.scrollLeft > 1;
      const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdge((p) => (p.l === l && p.r === r ? p : { l, r }));
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || el.scrollWidth <= el.clientWidth) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += e.deltaY * unit;
      e.preventDefault();
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    return () => {
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", onWheel);
      ro.disconnect();
    };
  }, [snap.topics.length, canInvite]);
  useEffect(() => {
    navRef.current?.querySelector<HTMLElement>(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);
  const page = (dir: 1 | -1) => {
    const el = navRef.current;
    if (el) el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.6), behavior: "smooth" });
  };
  const tab =(t: (typeof snap.topics)[number]) => {
    const d = t.discussionId ? snap.discussions.find((x) => x.id === t.discussionId) : undefined;
    const who = t.memberIds ? `成员：${t.memberIds.map((id) => snap.members.find((m) => m.id === id)?.name ?? "?").join("、")}` : "全员";
    const live = d && isLive(d.status);
    const tabBtn = (
      <button
        key={t.id}
        role="tab"
        aria-selected={t.id === activeId}
        className={cx("tab", t.id === activeId && "on", t.discussionId && "disc", d && !live && "ended")}
        onClick={() => dispatch({ type: "select_topic", topicId: t.id })}
        title={d ? `${d.question}\n${who}` : who}
      >
        {t.discussionId ? <IDiscuss size={14} /> : <IHash size={14} />}
        <span className="tab-name">{t.discussionId ? t.name.replace(/^讨论[：:]\s*/, "") : t.name}</span>
        {live && <span className="tab-live">讨论中</span>}
        {t.memberIds && !t.discussionId && <span className="tab-count">{t.memberIds.length}</span>}
        {busyTopics.has(t.id) && t.id !== activeId && <i className="tab-dot" title="有成员正在输入" />}
      </button>
    );
    if (t.id !== activeId || !canInvite) return tabBtn;
    return (
      <Fragment key={t.id}>
        {tabBtn}
        <button className="tab add tab-invite" onClick={() => setInviting(true)} title={`拉人进「${t.name}」：被拉进来的成员 @ 它时会先看到这个话题之前的记录`}>
          <IUsers size={13} />
          拉人
        </button>
      </Fragment>
    );
  };
  return (
    <nav className="tabs" role="tablist" aria-label="话题" ref={navRef}>
      {edge.l && (
        <button className="tabs-arrow left" onClick={() => page(-1)} title="往左看更多话题" aria-label="往左滚动话题">
          <IChevronLeft size={14} />
        </button>
      )}
      {normal.map(tab)}
      {discs.length > 0 && <span className="tabs-sep" />}
      {discs.map(tab)}
      <button className="tab add" onClick={() => setCreating(true)} title="新话题">
        <IPlus size={14} />
        话题
      </button>
      {edge.r && (
        <button className="tabs-arrow right" onClick={() => page(1)} title="往右看更多话题" aria-label="往右滚动话题">
          <IChevronRight size={14} />
        </button>
      )}
      {creating && <TopicDialog snap={snap} onClose={() => setCreating(false)} />}
      {inviting && active && <TopicInviteDialog snap={snap} topic={active} onClose={() => setInviting(false)} />}
    </nav>
  );
}

function TopicInviteDialog({ snap, topic, onClose }: { snap: GroupSnapshot; topic: Topic; onClose: () => void }) {
  const inside = snap.members.filter((m) => !m.removed && topic.memberIds?.includes(m.id));
  const outside = snap.members.filter((m) => !m.removed && !topic.memberIds?.includes(m.id));
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!picked.length) return;
    setBusy(true);
    try {
      const t = await hub("addTopicMembers", topic.id, picked);
      dispatch({ type: "hub", u: { type: "topic", topic: t } });
      onClose();
    } catch {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`拉人进「${topic.name}」`}
      subtitle={`现在在里面的：${inside.map((m) => m.name).join("、") || "没有人"}。拉进来的成员不会马上被叫醒；之后 @ 它时，它会先看到这个话题之前的记录。`}
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={busy || picked.length === 0} onClick={() => void submit()}>
            拉进来
          </button>
        </>
      }
    >
      <div className="field">
        <span className="label">选要拉进来的成员</span>
        <div className="chips">
          {outside.map((m) => {
            const on = picked.includes(m.id);
            return (
              <label key={m.id} className={cx("chip", on && "on")}>
                <input type="checkbox" checked={on} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} />
                <Avatar text={initials(m.name)} color={memberColor(m, snap.members)} size={20} />
                {m.name}
              </label>
            );
          })}
        </div>
        {inside.length === 1 && <em className="hint">这里现在是和 {inside[0]!.name} 的私聊；拉人之后不 @ 的消息就不再直接给 {inside[0]!.name} 了。</em>}
      </div>
    </Modal>
  );
}

function TopicDialog({ snap, onClose }: { snap: GroupSnapshot; onClose: () => void }) {
  const members = snap.members.filter((m) => !m.removed);
  const [name, setName] = useState("");
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<string[]>(members.map((m) => m.id));
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const t = await hub("createTopic", snap.group.id, name.trim(), all ? null : picked);
      dispatch({ type: "hub", u: { type: "topic", topic: t } });
      dispatch({ type: "select_topic", topicId: t.id });
      onClose();
    } catch {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="新话题"
      subtitle="话题把一件事的讨论和产物收在一起；可以只拉部分成员进来。"
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={busy || !name.trim() || (!all && picked.length === 0)} onClick={() => void submit()}>
            创建
          </button>
        </>
      }
    >
      <label className="field">
        <span className="label">话题名</span>
        <div className="input-prefix">
          <IHash size={14} />
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如 UI、后端" onKeyDown={(e) => e.key === "Enter" && void submit()} />
        </div>
      </label>
      <div className="field">
        <span className="label">参与成员</span>
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          <span>全员（以后拉进群的人也在）</span>
        </label>
        {!all && (
          <div className="chips">
            {members.map((m) => {
              const on = picked.includes(m.id);
              return (
                <label key={m.id} className={cx("chip", on && "on")}>
                  <input type="checkbox" checked={on} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} />
                  <Avatar text={initials(m.name)} color={memberColor(m, snap.members)} size={20} />
                  {m.name}
                </label>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

function fmtChars(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k 字` : `${n} 字`;
}

function PinnedBar({ goal, spec, limit }: { goal: string; spec: string; limit: number }) {
  const [open, setOpen] = useState(false);
  const specLines = spec ? spec.split("\n").length : 0;
  const specChars = spec.length;
  const tooLong = specChars > limit;
  const goalLine = goal.split("\n")[0] ?? "";
  return (
    <div className={cx("pin", open && "open")}>
      <button className="pin-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <IPin size={14} />
        <span className="pin-label">目标</span>
        <span className="pin-goal">{goalLine || "建群时没写目标"}</span>
        <span
          className={cx("pin-spec mono", tooLong && "over")}
          title={tooLong ? "超过压缩上限，会按群设置自动派压缩任务；可在协作的上下文页查看或还原" : "每次唤醒重新读取 SPEC.md，已确认的历史章节按版本折叠"}
        >
          SPEC.md{specLines ? ` · ${specLines} 行 · ${fmtChars(specChars)}` : " · 暂无"}
          {tooLong && " · 超长"}
        </span>
        <IChevronDown size={14} className="pin-chev" />
      </button>
      {open && (
        <div className="pin-body">
          <section className="pin-sec">
            <h4>项目目标</h4>
            <p className="pre-line">{goal || "建群时没写目标。"}</p>
          </section>
          <section className="pin-sec spec">
            <h4>SPEC.md</h4>
            {spec ? <Markdown text={spec} className="spec-md" /> : <p className="muted">还没有 SPEC.md</p>}
          </section>
        </div>
      )}
    </div>
  );
}

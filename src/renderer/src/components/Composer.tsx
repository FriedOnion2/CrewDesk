import { plural, tr } from "../../../shared/i18n.js";
import { topicLabel } from "../util.js";
import { planRoute, routeLabel } from "../../../shared/team.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { AttachmentUpload, GroupSnapshot, Topic } from "../../../shared/types.js";
import { ATTACHMENT_LIMITS, PERMISSION_LABEL } from "../../../shared/types.js";
import { hub, toast, updateMemberWithConfirm } from "../actions";
import { dispatch, getState, useApp } from "../store";
import { cx, fmtBytes, fmtHM, initials, memberColor, roleLabel, roleName } from "../util";
import { PendingFiles, type PendingFile } from "./Attachments";
import { INSERT_EVENT } from "./FilesPanel";
import { APPEND_EVENT } from "./EvRef";
import { Avatar, Kbd, StateDot } from "./common";
import { IAt, IClip, IDiscuss, IGlobe, IMonitor, IRole, ISend, ISlash, ISpinner, ITerminal, IX } from "./icons";
import { PreviewDialog } from "./PreviewDialog";

interface MentionState {
  /** @ 所在位置 */
  start: number;
  query: string;
}

/** 光标前最近的一个 @，且 @ 和光标之间没有空白 */
function findMention(text: string, caret: number): MentionState | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query) || query.length > 20) return null;
  const prev = at > 0 ? before[at - 1] : "";
  // 邮箱之类的 a@b 不触发
  if (prev && /[A-Za-z0-9._%+-]/.test(prev)) return null;
  return { start: at, query };
}

// 命令名中英文都认：/插话 和 /steer 一样
const ROLE_CMD = /^\/(?:角色|role)\s+@(\S+)\s+(.+)$/i;
const STEER_CMD = /^\/(?:插话|steer)\s+@(\S+)\s+([\s\S]+)$/i;
const DISCUSS_CMD = /^\/(?:讨论|discuss)(?:\s+([\s\S]*))?$/i;
const IS_STEER = /^\/(?:插话|steer\b)/i;
const IS_ROLE = /^\/(?:角色|role\b)/i;
/** 「手写」：不用预设角色 */
const MANUAL_ROLE = ["手写", "manual"];

interface Command {
  name: string;
  /** 英文别名 */
  alias: string;
  insert: string;
  usage: string;
  desc: string;
  icon: ReactNode;
}
const COMMANDS: Command[] = [
  { name:"查规格", alias:"spec", insert:"/spec ", usage:tr("/spec 日期、地点","/spec date,place"), desc:tr("本机批查 SPEC 单行字段，不调用模型","Look up SPEC fields locally without a model"), icon:<ITerminal /> },
  { name: "讨论", alias: "discuss", insert: tr("/讨论 ", "/discuss "), usage: tr("/讨论 问题", "/discuss question"), desc: tr("几位成员多轮讨论，主持人写结论", "Several members discuss over multiple rounds; the host writes the conclusion"), icon: <IDiscuss /> },
  { name: "插话", alias: "steer", insert: tr("/插话 @", "/steer @"), usage: tr("/插话 @名字 内容", "/steer @name message"), desc: tr("塞进正在干活的成员这一轮", "Steer a working member mid-turn"), icon: <ITerminal /> },
  { name: "角色", alias: "role", insert: tr("/角色 @", "/role @"), usage: tr("/角色 @名字 角色名、角色名", "/role @name role, role"), desc: tr("给成员换角色，可以同时担任几个（「手写」不用预设）", "Change a member's roles; it can hold several (\"manual\" skips the presets)"), icon: <IRole /> },
];

type Pop =
  | { kind: "mention"; m: MentionState }
  | { kind: "cmd"; query: string }
  | { kind: "role"; start: number; query: string }
  | null;

export function Composer({ snap, topic, onDiscuss }: { snap: GroupSnapshot; topic: Topic; onDiscuss: (question: string) => void }) {
  const roles = useApp((s) => s.roles);
  const [text, setText] = useState("");
  const [pop, setPop] = useState<Pop>(null);
  const [sel, setSel] = useState(0);
  const [sending, setSending] = useState(false);
  /** 追加模式：这次发的话补给你之前发的哪条消息 */
  const [appendTo, setAppendTo] = useState<number | null>(null);
  /** 追加时点掉的收件人（默认原消息叫醒的人都发） */
  const [appendOff, setAppendOff] = useState<string[]>([]);
  const [focused, setFocused] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const plan = snap.group.adaptive && !appendTo && !files.length && !text.startsWith("/")
    ? planRoute(snap.group, topic, snap.members, text, new Set(snap.runtimes.filter((rt) => rt.paused).map((rt) => rt.memberId)),snap.runtimes)
    : undefined;
  const suggested = plan?.suggestedId && snap.members.find((m) => m.id === plan.suggestedId);
  const [dragging, setDragging] = useState(false);
  const fileSeq = useRef(0);
  const filesRef = useRef(files);
  filesRef.current = files;
  // 离开时把图片预览的 blob 地址还回去
  useEffect(() => () => filesRef.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []);

  const addFiles = (list: Iterable<File>) => {
    const { count, fileBytes, totalBytes } = ATTACHMENT_LIMITS;
    const next = [...files];
    for (const raw of list) {
      if (next.length >= count) {
        toast(tr(`一条消息最多带 ${count} 个附件`, `A message can carry at most ${plural(count, "attachment")}`));
        break;
      }
      if (raw.size > fileBytes) {
        toast(tr(`「${raw.name}」超过 ${fmtBytes(fileBytes)}`, `"${raw.name}" is larger than ${fmtBytes(fileBytes)}`));
        continue;
      }
      if (next.reduce((n, f) => n + f.file.size, 0) + raw.size > totalBytes) {
        toast(tr(`附件一共不能超过 ${fmtBytes(totalBytes)}`, `Attachments can't exceed ${fmtBytes(totalBytes)} in total`));
        break;
      }
      // 截图直接粘贴时浏览器给的名字都是 image.png：换成带时间的名字，免得重名
      const file =
        raw.type.startsWith("image/") && /^image\.\w+$/i.test(raw.name)
          ? new File([raw], `${tr("粘贴的图片", "Pasted image")} ${fmtHM(Date.now()).replace(":", "")}-${fileSeq.current + 1}.${raw.name.split(".").pop()}`, { type: raw.type })
          : raw;
      next.push({ id: ++fileSeq.current, file, preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined });
    }
    setFiles(next);
    ta.current?.focus();
  };
  // 让只读的验收成员看到界面（SPEC #17）：你主动截，先放进待发附件，看过再发
  const captureWindow = async () => {
    try {
      const up = await hub("captureWindow");
      addFiles([new File([up.data as Uint8Array<ArrayBuffer>], up.name, { type: up.mime ?? "image/png" })]);
      const blind = snap.members.filter((m) => !m.removed && m.providerId.startsWith("api-"));
      toast(
        tr(
          `已截取当前窗口，放进了待发附件。发之前看一眼有没有不想给成员看的内容。${blind.length ? `API 成员（${blind.map((m) => m.name).join("、")}）只能拿到图片路径，看不到画面。` : ""}`,
          `Captured this window and added it to your pending attachments. Check it for anything you don't want members to see before sending.${blind.length ? ` API members (${blind.map((m) => m.name).join(", ")}) only get the image path and can't see the picture.` : ""}`,
        ),
        "info",
      );
    } catch {
      /* 已弹 toast */
    }
  };
  const [preview, setPreview] = useState(false);
  const attachShot = (up: AttachmentUpload) => {
    addFiles([new File([up.data as Uint8Array<ArrayBuffer>], up.name, { type: up.mime ?? "image/png" })]);
    toast(tr("网页截图放进了待发附件，看过再发", "Page screenshot added to your pending attachments. Review it before sending"), "info");
  };
  const removeFile = (id: number) =>
    setFiles((fs) => {
      const hit = fs.find((f) => f.id === id);
      if (hit?.preview) URL.revokeObjectURL(hit.preview);
      return fs.filter((f) => f.id !== id);
    });
  const clearFiles = () => {
    files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setFiles([]);
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (!pasted.length) return;
    e.preventDefault();
    addFiles(pasted);
  };
  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    addFiles([...e.dataTransfer.files]);
  };

  const topicMembers = useMemo(
    () => snap.members.filter((m) => !m.removed && (topic.memberIds === null || topic.memberIds.includes(m.id))),
    [snap.members, topic.memberIds],
  );

  type Item = { key: string; label: ReactNode; sub?: ReactNode; icon: ReactNode; apply: () => void };
  const items: Item[] = useMemo(() => {
    if (!pop) return [];
    if (pop.kind === "cmd") {
      const ql = pop.query.toLowerCase();
      return COMMANDS.filter((c) => c.name.startsWith(pop.query) || c.alias.startsWith(ql) || c.insert.includes(pop.query)).map((c) => ({
        key: c.name,
        label: <span className="mono">{c.usage}</span>,
        sub: c.desc,
        icon: <span className="pop-ico">{c.icon}</span>,
        apply: () => replaceAll(c.insert),
      }));
    }
    if (pop.kind === "role") {
      const q = pop.query.toLowerCase();
      const list = [
        ...roles.map((r) => ({ id: r.id, name: roleLabel(r), sub: tr(`建议权限：${PERMISSION_LABEL[r.suggestedTier]}`, `Suggested permission: ${PERMISSION_LABEL[r.suggestedTier]}`) })),
        { id: "", name: tr("手写", "manual"), sub: tr("不用预设，用补充里写的定位", "No preset; use the role described in the member's notes") },
      ];
      return list
        .filter((r) => r.name.toLowerCase().includes(q))
        .map((r) => ({
          key: r.id || "manual",
          label: r.name,
          sub: r.sub,
          icon: (
            <span className="pop-ico">
              <IRole />
            </span>
          ),
          apply: () => replaceRange(pop.start, r.name),
        }));
    }
    const q = pop.m.query.toLowerCase();
    return topicMembers
      .filter((m) => m.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
      .map((m) => {
        const rt = snap.runtimes.find((r) => r.memberId === m.id);
        return {
          key: m.id,
          label: m.name,
          sub: (
            <>
              {m.model} · {roleName(roles, m.roleIds, m.roleExtra)}
              {rt && <StateDot state={rt.state} label />}
            </>
          ),
          icon: <Avatar text={initials(m.name)} color={memberColor(m, snap.members)} size={24} providerId={m.providerId} />,
          apply: () => pickMember(pop.m, m.name),
        };
      });
  }, [pop, topicMembers, roles, snap.runtimes, snap.members, text]);

  // 自动长高：最多 10 行左右，超出滚动。窗口宽度变了也要重量（占位文字换行数会变）
  const fitHeight = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(240, Math.max(22, el.scrollHeight))}px`;
  };
  useLayoutEffect(fitHeight, [text]);
  useEffect(() => {
    window.addEventListener("resize", fitHeight);
    return () => window.removeEventListener("resize", fitHeight);
  }, []);

  const setCaret = (pos: number) =>
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(pos, pos);
    });

  // 文件区点「引用到输入框」：插到光标处
  useEffect(() => {
    const onInsert = (e: Event) => {
      const piece = String((e as CustomEvent<string>).detail ?? "");
      const el = ta.current;
      const start = el ? el.selectionStart : text.length;
      const end = el ? el.selectionEnd : text.length;
      const before = text.slice(0, start);
      const glue = before && !/\s$/.test(before) ? " " : "";
      setText(before + glue + piece + text.slice(end));
      setCaret(start + glue.length + piece.length);
    };
    window.addEventListener(INSERT_EVENT, onInsert);
    return () => window.removeEventListener(INSERT_EVENT, onInsert);
  });

  // 消息旁点「追加」，或输入框为空时按 ↑：进入追加模式
  useEffect(() => {
    const onAppend = (e: Event) => {
      const id = Number((e as CustomEvent<number>).detail);
      if (!snap.events.some((x) => x.id === id && x.kind === "message" && x.memberId === null && !(x.payload as { recalledAt?: number }).recalledAt)) return;
      setAppendTo(id);
      ta.current?.focus();
    };
    window.addEventListener(APPEND_EVENT, onAppend);
    return () => window.removeEventListener(APPEND_EVENT, onAppend);
  });
  // 换话题就退出追加
  useEffect(() => setAppendTo(null), [topic.id]);
  const appendEv = appendTo !== null ? snap.events.find((x) => x.id === appendTo) : undefined;
  useEffect(() => setAppendOff([]), [appendTo]);
  // 原消息叫醒过的人（没叫醒的不算），按成员顺序
  const appendRecipients = useMemo(() => {
    const d = (appendEv?.payload as { delivery?: Record<string, string> } | undefined)?.delivery ?? {};
    return topicMembers.filter((m) => d[m.id] && d[m.id] !== "suppressed");
  }, [appendEv, topicMembers]);
  const appendPicked = appendRecipients.filter((m) => !appendOff.includes(m.id));
  const lastMine = () => {
    for (let i = snap.events.length - 1; i >= 0; i--) {
      const e = snap.events[i]!;
      if (e.kind === "message" && e.memberId === null && e.topicId === topic.id && !(e.payload as { recalledAt?: number }).recalledAt) return e.id;
    }
    return null;
  };

  const quickTarget = useMemo(() => {
    if (topic.discussionId || appendTo !== null) return null;
    const id = lastMine();
    if (id === null) return null;
    const p = snap.events.find((x) => x.id === id)?.payload as { appendTo?: number } | undefined;
    const orig = p?.appendTo !== undefined ? snap.events.find((x) => x.id === p.appendTo) : undefined;
    return orig && !(orig.payload as { recalledAt?: number }).recalledAt ? orig.id : id;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.events, topic.id, topic.discussionId, appendTo]);
  const quickEv = quickTarget !== null ? snap.events.find((x) => x.id === quickTarget) : undefined;
  const canQuick = quickTarget !== null && !!(text.trim() || files.length) && !text.trim().startsWith("/");

  const refreshPop = (value: string, caret: number) => {
    setSel(0);
    const before = value.slice(0, caret);
    if (/^\/\S*$/.test(before) && !value.slice(caret).trim()) {
      const q = before.slice(1);
      if (!COMMANDS.some((c) => c.name === q || c.alias === q.toLowerCase())) return setPop({ kind: "cmd", query: q });
    }
    const rm = /^\/(?:角色|role)\s+@\S+\s+(\S*)$/i.exec(before);
    if (rm) return setPop({ kind: "role", start: caret - (rm[1] ?? "").length, query: rm[1] ?? "" });
    const m = findMention(value, caret);
    setPop(m ? { kind: "mention", m } : null);
  };

  const replaceAll = (v: string) => {
    setText(v);
    setCaret(v.length);
    // 插话、角色命令紧接着要选成员
    if (v.endsWith("@")) setPop({ kind: "mention", m: { start: v.length - 1, query: "" } });
    else setPop(null);
    setSel(0);
  };
  const replaceRange = (start: number, word: string) => {
    const caret = ta.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, start)}${word}${text.slice(caret)}`;
    setText(next);
    setPop(null);
    setCaret(start + word.length);
  };
  const pickMember = (m: MentionState, name: string) => {
    const caret = ta.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, m.start)}@${name} ${text.slice(caret)}`;
    const pos = m.start + name.length + 2;
    setText(next);
    setCaret(pos);
    const before = next.slice(0, pos);
    if (/^\/(?:角色|role)\s+@\S+\s$/i.test(before)) setPop({ kind: "role", start: pos, query: "" });
    else setPop(null);
    setSel(0);
  };

  const runRoleCommand = async (raw: string): Promise<boolean> => {
    const m = ROLE_CMD.exec(raw.trim());
    if (!m) {
      toast(tr("用法：/角色 @名字 角色名（几个角色用「、」隔开；写「手写」表示不用预设）", "Usage: /role @name role (separate several roles with commas; write \"manual\" for no preset)"));
      return false;
    }
    const [, who, roleText] = m;
    const member = snap.members.find((x) => !x.removed && x.name === who);
    if (!member) {
      toast(tr(`群里没有叫「${who}」的成员`, `No member named "${who}" in this group`));
      return false;
    }
    const rn = (roleText ?? "").trim();
    const { roles } = getState();
    const roleIds: string[] = [];
    if (!MANUAL_ROLE.includes(rn.toLowerCase())) {
      for (const part of rn.split(/\s*[、,，+]\s*/).filter(Boolean)) {
        const role =
          roles.find((r) => r.name === part) ??
          roles.find((r) => roleLabel(r).toLowerCase() === part.toLowerCase()) ??
          roles.find((r) => r.id === part);
        if (!role) {
          toast(tr(`没有叫「${part}」的角色。可用：${roles.map((r) => r.name).join("、")}`, `No role named "${part}". Available: ${roles.map((r) => roleLabel(r)).join(", ")}`));
          return false;
        }
        if (!roleIds.includes(role.id)) roleIds.push(role.id);
      }
    }
    if (roleIds.length === member.roleIds.length && roleIds.every((id) => member.roleIds.includes(id))) {
      toast(tr(`${member.name} 已经是「${roleName(roles, roleIds, member.roleExtra)}」了`, `${member.name} is already "${roleName(roles, roleIds, member.roleExtra)}"`), "info");
      return true;
    }
    const updated = await updateMemberWithConfirm(member, { roleIds });
    if (updated) toast(tr(`${member.name} 的角色已换成「${roleName(roles, updated.roleIds, updated.roleExtra)}」`, `${member.name}'s role is now "${roleName(roles, updated.roleIds, updated.roleExtra)}"`), "info");
    return updated !== null;
  };

  /** quick：一键追加到这条（不进追加模式，收件人用原消息叫醒的人） */
  const send = async (quick?: number) => {
    const value = text;
    if ((!value.trim() && !files.length) || sending) return;
    if (files.length && value.trim().startsWith("/")) {
      toast(tr("附件只能随普通消息发送：先去掉命令，或者把附件移除", "Attachments can only go with a regular message. Remove the command or the attachments first"));
      return;
    }
    setSending(true);
    setPop(null);
    try {
      if (appendTo !== null && /^\/(?:spec|查规格)(?:\s|$)/i.test(value.trim())) {
        toast(tr("请先退出追加模式，再发送本地查询", "Exit append mode before a local lookup"));
        return;
      }
      const discussCmd = DISCUSS_CMD.exec(value.trim());
      if (discussCmd) {
        onDiscuss((discussCmd[1] ?? "").trim());
        setText("");
        return;
      }
      if (IS_STEER.test(value.trim())) {
        const sc = STEER_CMD.exec(value.trim());
        const member = sc ? topicMembers.find((x) => x.name === sc[1]) : undefined;
        if (!sc) toast(tr("用法：/插话 @名字 内容（成员正在干活时直接塞进它这一轮）", "Usage: /steer @name message (goes straight into the member's current turn while it's working)"));
        else if (!member) toast(tr(`这个话题里没有叫「${sc[1]}」的成员`, `No member named "${sc[1]}" in this topic`));
        else {
          const ev = await hub("steerMember", member.id, topic.id, sc[2] ?? "");
          dispatch({ type: "hub", u: { type: "event", event: ev } });
          setText("");
        }
        return;
      }
      if (IS_ROLE.test(value.trim())) {
        if (await runRoleCommand(value)) setText("");
        return;
      }
      const uploads: AttachmentUpload[] = await Promise.all(
        files.map(async (f) => ({ name: f.file.name, mime: f.file.type || undefined, data: new Uint8Array(await f.file.arrayBuffer()) })),
      );
      const target = quick ?? appendTo;
      if (quick === undefined && appendTo !== null && appendRecipients.length && !appendPicked.length && !/@\S/.test(value)) {
        toast(tr("至少选一个人，或者在正文里 @ 要叫的人", "Pick at least one person, or @ whoever you want in the message"));
        return;
      }
      const ev =
        target !== null
          ? await hub("appendToMessage", target, value, uploads, quick === undefined && appendOff.length ? appendPicked.map((m) => m.id) : undefined)
          : await hub("sendMessage", snap.group.id, topic.id, value, uploads);
      setAppendTo(null);
      dispatch({ type: "hub", u: { type: "event", event: ev } });
      setText("");
      clearFiles();
    } catch {
      /* 已弹 toast，保留草稿 */
    } finally {
      setSending(false);
      ta.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return; // 输入法正在选词
    if (pop && items.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSel((s) => (s + 1) % items.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (s - 1 + items.length) % items.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        (items[sel] ?? items[0])?.apply();
        return;
      }
    }
    if (pop && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setPop(null);
      return;
    }
    if (appendTo !== null && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setAppendTo(null);
      return;
    }
    // 输入框是空的：↑ 追加到你在这个话题最近发的一条
    if (e.key === "ArrowUp" && !text && !files.length && appendTo === null && !topic.discussionId) {
      const id = lastMine();
      if (id !== null) {
        e.preventDefault();
        setAppendTo(id);
        return;
      }
    }
    // Ctrl/⌘+Enter：一键追加到你上一条
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canQuick) {
      e.preventDefault();
      void send(quickTarget!);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const insertAtCaret = (s: string) => {
    const el = ta.current;
    const caret = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? caret;
    const pre = text.slice(0, caret);
    const pad = s === "@" && pre && !/\s$/.test(pre) ? " " : "";
    const next = `${pre}${pad}${s}${text.slice(end)}`;
    setText(next);
    const pos = caret + pad.length + s.length;
    setCaret(pos);
    refreshPop(next, pos);
  };

  const isCmd = text.trimStart().startsWith("/");
  const placeholder = appendTo !== null
    ? tr("补充给这条消息叫醒的成员：还在干的直接塞进它这一轮，Esc 取消", "Add to the members this message woke; anyone still working gets it mid-turn. Esc to cancel")
    : topic.discussionId
    ? tr("在讨论里补充：你说的话不会唤醒成员，参与者下一轮会看到", "Add to the discussion: this won't wake members; participants see it next round")
    : topic.memberIds?.length === 1 && topicMembers.length === 1
    ? tr(`和 ${topicMembers[0]!.name} 私聊：不用 @ 它就会回，/ 打开命令`, `DM with ${topicMembers[0]!.name}: it replies without an @. / for commands`)
    : tr(`发到 # ${topic.name}　@ 成员派活，/ 打开命令`, `Message #${topicLabel(topic.name)} · @ a member to assign, / for commands`);
  const popTitle = pop?.kind === "cmd" ? tr("命令", "Commands") : pop?.kind === "role" ? tr("角色", "Roles") : tr("成员", "Members");

  return (
    <div className="composer-wrap">
      <div
        className={cx("composer", focused && "focus", isCmd && "cmd", snap.group.frozen && "frozen", dragging && "drop")}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {plan && <div className="route-preview">
          <span>{tr(`${plan.label} · ${snap.members.find((m) => m.id === plan.memberId)?.name} 接收`, `${routeLabel(plan.label)} · to ${snap.members.find((m) => m.id === plan.memberId)?.name}`)}</span>
          {suggested && <button type="button" className="link-btn" title={tr("该成员有写入权限，点击后改为直接点名", "This member can write. Click to @ it directly instead")}
            onClick={() => { setText(`@${suggested.name} ${text}`); ta.current?.focus(); }}>{tr(`改为 @${suggested.name}（可写）`, `Switch to @${suggested.name} (can write)`)}</button>}
        </div>}
        {dragging && <div className="drop-hint">{tr("松开即可添加附件", "Drop to attach")}</div>}
        <PendingFiles files={files} onRemove={removeFile} />
        {appendEv && (
          <div className="append-chip" role="status">
            <span className="append-label">{tr(`追加到 #${appendEv.id}`, `Add to #${appendEv.id}`)}</span>
            <span className="append-quote">{String((appendEv.payload as { text?: string }).text ?? "").replace(/\s+/g, " ").slice(0, 60)}</span>
            <button type="button" className="icon-btn xs" title={tr("不追加了（Esc）", "Cancel adding (Esc)")} aria-label={tr("不追加了", "Cancel adding")} onMouseDown={(e) => e.preventDefault()} onClick={() => setAppendTo(null)}>
              <IX size={12} />
            </button>
            <div className="append-to">
              {appendRecipients.length > 0 && <span className="muted">{tr("发给", "To")}</span>}
              {appendRecipients.map((m) => {
                const on = !appendOff.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={cx("append-who", on && "on")}
                    aria-pressed={on}
                    title={on ? tr(`点一下不发给 ${m.name}`, `Click to leave out ${m.name}`) : tr(`点一下也发给 ${m.name}`, `Click to include ${m.name}`)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setAppendOff((off) => (on ? [...off, m.id] : off.filter((x) => x !== m.id)))}
                  >
                    {m.name}
                  </button>
                );
              })}
              <span className="muted">{appendRecipients.length ? tr("· 正文里 @ 谁也会叫上", "· anyone you @ in the message is woken too") : tr("原消息没叫醒人：正文里 @ 谁就发给谁，不 @ 交给主持人", "The original message woke no one: it goes to whoever you @, or to the host if you @ no one")}</span>
            </div>
          </div>
        )}
        {pop && items.length > 0 && (
          <div className="pop-list" role="listbox" aria-label={popTitle}>
            <div className="pop-title">{popTitle}</div>
            {items.map((it, i) => (
              <div
                key={it.key}
                role="option"
                aria-selected={i === sel}
                className={cx("pop-item", i === sel && "on")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  it.apply();
                }}
                onMouseEnter={() => setSel(i)}
              >
                {it.icon}
                <span className="pop-label">{it.label}</span>
                {it.sub && <span className="pop-sub">{it.sub}</span>}
              </div>
            ))}
            <div className="pop-foot">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> {tr("选择", "select")} <Kbd>Enter</Kbd> {tr("确定", "confirm")} <Kbd>Esc</Kbd> {tr("关闭", "close")}
            </div>
          </div>
        )}
        <textarea
          ref={ta}
          value={text}
          rows={1}
          aria-label={tr("消息", "Message")}
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            refreshPop(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onKeyUp={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") refreshPop(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onClick={(e) => refreshPop(e.currentTarget.value, e.currentTarget.selectionStart)}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setPop(null);
          }}
        />
        <div className="composer-bar">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <button
            className="icon-btn sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fileInput.current?.click()}
            title={tr("添加附件（也可以直接粘贴或拖进来）", "Add attachments (you can also paste or drag them in)")}
            aria-label={tr("添加附件", "Add attachments")}
          >
            <IClip />
          </button>
          <button
            className="icon-btn sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void captureWindow()}
            title={tr("截取这个窗口，作为图片附件（只截应用窗口，不截桌面；发之前可以先看一眼再移除）", "Capture this window as an image attachment (app window only, not the desktop; you can review or remove it before sending)")}
            aria-label={tr("截取群窗口", "Capture group window")}
          >
            <IMonitor />
          </button>
          <button
            className="icon-btn sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPreview(true)}
            title={tr("打开本机网页预览（项目的 dev server），一键截图附上", "Open a local web preview (the project's dev server) and attach a screenshot in one click")}
            aria-label={tr("网页预览与截图", "Web preview and screenshot")}
          >
            <IGlobe />
          </button>
          <button className="icon-btn sm" onMouseDown={(e) => e.preventDefault()} onClick={() => insertAtCaret("@")} title={tr("提及成员", "Mention a member")} aria-label={tr("提及成员", "Mention a member")}>
            <IAt />
          </button>
          <button
            className="icon-btn sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!text) insertAtCaret("/");
              else ta.current?.focus();
            }}
            title={tr("命令", "Commands")}
            aria-label={tr("命令", "Commands")}
            disabled={!!text}
          >
            <ISlash />
          </button>
          {!topic.discussionId && (
            <button className="icon-btn sm" onMouseDown={(e) => e.preventDefault()} onClick={() => onDiscuss("")} title={tr("发起讨论", "Start discussion")} aria-label={tr("发起讨论", "Start discussion")}>
              <IDiscuss />
            </button>
          )}
          <span className="composer-hint">
            {snap.group.frozen ? (
              tr("群已冻结：消息照发，但不会唤醒成员", "Group is frozen: messages still send, but won't wake members")
            ) : (
              <>
                <Kbd>Enter</Kbd> {tr("发送", "send")}　<Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> {tr("换行", "new line")}
                {quickTarget !== null && <>　<Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> {tr("追加到上一条", "add to last")}</>}
              </>
            )}
          </span>
          {canQuick && quickEv && (
            <button
              type="button"
              className="send-append"
              disabled={sending}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void send(quickTarget!)}
              title={tr(
                `追加到你上一条 #${quickEv.id}「${String((quickEv.payload as { text?: string }).text ?? "").replace(/\s+/g, " ").slice(0, 40)}」：还在干的成员直接塞进它这一轮，干完的重新叫醒（Ctrl+Enter）`,
                `Add to your last message #${quickEv.id} "${String((quickEv.payload as { text?: string }).text ?? "").replace(/\s+/g, " ").slice(0, 40)}": members still working get it mid-turn, finished ones are woken again (Ctrl+Enter)`,
              )}
            >
              {tr("追加", "Add")} <span className="muted">#{quickEv.id}</span>
            </button>
          )}
          <button className="send" disabled={sending || (!text.trim() && !files.length)} onClick={() => void send()} aria-label={tr("发送", "Send")} title={tr("发送（Enter）", "Send (Enter)")}>
            {sending ? <ISpinner size={16} /> : <ISend />}
          </button>
        </div>
      </div>
      {preview && <PreviewDialog snap={snap} onClose={() => setPreview(false)} onShot={attachShot} />}
    </div>
  );
}

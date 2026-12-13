// 搜群记录：按关键词（几个词用空格隔开，都要有）或 #序号找，可以只看某位成员；点结果跳到原位。Ctrl+F 打开。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { topicLabel } from "../util.js";
import type { GroupEvent, GroupSnapshot } from "../../../shared/types.js";
import { searchSnippet, searchTerms } from "../../../shared/search.js";
import { tr } from "../../../shared/i18n.js";
import { hub, jumpToEvent } from "../actions";
import { cx, fmtTime, memberName } from "../util";
import { ISearch } from "./icons";

const KIND_LABEL: Partial<Record<GroupEvent["kind"], string>> = {
  worklog: tr("过程", "Log"),
  tool_call: tr("工具", "Tool"),
  system: tr("系统", "System"),
  artifact: tr("卡片", "Card"),
  approval: tr("审批", "Approval"),
  task_update: tr("任务", "Task"),
};

/** 摘要里把搜索词标出来 */
function highlight(text: string, terms: string[]): ReactNode {
  if (!terms.length) return text;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

export function SearchButton({ snap }: { snap: GroupSnapshot }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [who, setWho] = useState("");
  const [hits, setHits] = useState<GroupEvent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const groupId = snap.group.id;

  // Ctrl+F 打开（输入框里也能用，浏览器自带的查找在这里没用）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setOpen(true);
        requestAnimationFrame(() => input.current?.select());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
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
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  // 换群时清空
  useEffect(() => {
    setQ("");
    setWho("");
    setHits(null);
  }, [groupId]);

  useEffect(() => {
    if (!open) return;
    const query = q.trim();
    if (!query) {
      setHits(null);
      return;
    }
    let alive = true;
    setLoading(true);
    const t = setTimeout(() => {
      const memberId = who === "" ? undefined : who === "me" ? null : who;
      hub("searchEvents", groupId, query, { memberId, limit: 60 })
        .then((r) => alive && setHits(r))
        .catch(() => alive && setHits([]))
        .finally(() => alive && setLoading(false));
    }, 220);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, who, groupId, open]);

  const terms = searchTerms(q);
  const topicName = (id: string) => topicLabel(snap.topics.find((t) => t.id === id)?.name);
  const authorOf = (e: GroupEvent) => (e.memberId ? memberName(snap.members, e.memberId) : e.kind === "message" ? tr("你", "You") : tr("系统", "System"));
  const members = snap.members.filter((m) => !m.removed);

  const go = (e: GroupEvent) => {
    setOpen(false);
    void jumpToEvent(e);
  };

  return (
    <div className="pop-anchor" ref={box}>
      <button className={cx("icon-btn", open && "on")} onClick={() => setOpen((o) => !o)} title={tr("搜群记录（Ctrl+F）", "Search group history (Ctrl+F)")} aria-label={tr("搜群记录", "Search group history")} aria-expanded={open}>
        <ISearch />
      </button>
      {open && (
        <div className="popover search-pop" role="dialog" aria-label={tr("搜群记录", "Search group history")}>
          <div className="search-bar">
            <input
              ref={input}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && hits?.[0]) go(hits[0]);
              }}
              placeholder={tr("关键词，空格隔开；或 #序号", "Keywords separated by spaces, or #number")}
              aria-label={tr("搜索词", "Search terms")}
            />
            <select value={who} onChange={(e) => setWho(e.target.value)} aria-label={tr("发言人", "Speaker")}>
              <option value="">{tr("所有人", "Everyone")}</option>
              <option value="me">{tr("你和系统", "You and system")}</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          {hits === null ? (
            <p className="search-empty">{tr("搜所有话题里的消息、过程、卡片和系统提示，新的在前。回车跳到第一条。", "Searches messages, logs, cards and system notices in all topics, newest first. Press Enter to jump to the first hit.")}</p>
          ) : hits.length === 0 ? (
            <p className="search-empty">{loading ? tr("搜索中…", "Searching…") : tr("没找到。换个词，或者把发言人改成「所有人」。", "No results. Try other words, or set the speaker to “Everyone”.")}</p>
          ) : (
            <ul className={cx("search-list", loading && "stale")}>
              {hits.map((e) => (
                <li key={e.id}>
                  <button className="search-item" onClick={() => go(e)}>
                    <span className="search-meta">
                      <b>{authorOf(e)}</b>
                      {KIND_LABEL[e.kind] && <span className="search-kind">{KIND_LABEL[e.kind]}</span>}
                      <span>#{topicName(e.topicId)}</span>
                      <span className="grow" />
                      <span className="num">
                        #{e.id} · {fmtTime(e.createdAt)}
                      </span>
                    </span>
                    <span className="search-snippet">{highlight(searchSnippet(e, terms, 120), terms)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {hits && hits.length >= 60 && <p className="search-empty">{tr("只列出最新的 60 条，多加个词能找得更准。", "Showing only the 60 newest. Add a word to narrow it down.")}</p>}
        </div>
      )}
    </div>
  );
}

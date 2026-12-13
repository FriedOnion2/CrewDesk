// Ctrl/Cmd+K：跳到任意群，或当前群里的任意话题。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { stripDiscussion, topicLabel } from "../util.js";
import { tr } from "../../../shared/i18n.js";
import { selectGroup } from "../actions";
import { dispatch, useApp } from "../store";
import { cx, groupColor } from "../util";
import { Kbd } from "./common";
import { IDiscuss, IHash, ISearch } from "./icons";

interface Item {
  key: string;
  label: string;
  sub: string;
  icon: ReactNode;
  section: string;
  go: () => void;
}

export function QuickSwitcher({ onClose }: { onClose: () => void }) {
  const groups = useApp((s) => s.groups);
  const snap = useApp((s) => s.snap);
  const activeTopicId = useApp((s) => s.activeTopicId);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => input.current?.focus(), []);

  const items = useMemo(() => {
    const out: Item[] = [];
    if (snap) {
      for (const t of snap.topics) {
        if (t.id === activeTopicId) continue;
        out.push({
          key: `t-${t.id}`,
          label: t.discussionId ? stripDiscussion(t.name) : topicLabel(t.name),
          sub: t.discussionId ? tr(`讨论 · ${snap.group.name}`, `Discussion · ${snap.group.name}`) : snap.group.name,
          icon: t.discussionId ? <IDiscuss /> : <IHash />,
          section: tr("当前群的话题", "Topics in this group"),
          go: () => dispatch({ type: "select_topic", topicId: t.id }),
        });
      }
    }
    for (const g of groups) {
      if (g.id === snap?.group.id) continue;
      out.push({
        key: `g-${g.id}`,
        label: g.name,
        sub: g.status === "archived" ? tr(`已归档 · ${g.rootDir}`, `Archived · ${g.rootDir}`) : g.rootDir,
        icon: (
          <span className="qs-sq" style={{ background: groupColor(g.id) }}>
            {g.name.trim().charAt(0) || tr("群", "G")}
          </span>
        ),
        section: tr("群", "Groups"),
        go: () => void selectGroup(g.id),
      });
    }
    const s = q.trim().toLowerCase();
    return s ? out.filter((it) => it.label.toLowerCase().includes(s) || it.sub.toLowerCase().includes(s)) : out;
  }, [groups, snap, activeTopicId, q]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(".qs-item.on")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const go = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    it.go();
  };

  let lastSection = "";
  return (
    <div className="overlay qs-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qs" role="dialog" aria-modal="true" aria-label={tr("快速跳转", "Quick switcher")}>
        <div className="qs-input">
          <ISearch />
          <input
            ref={input}
            value={q}
            placeholder={tr("跳到群或话题…", "Jump to a group or topic…")}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(items.length - 1, s + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                go(items[sel]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
          />
        </div>
        <div className="qs-list" ref={list} role="listbox">
          {items.length === 0 && <div className="qs-empty">{tr("没有匹配的群或话题", "No matching groups or topics")}</div>}
          {items.map((it, i) => {
            const head = it.section !== lastSection ? it.section : null;
            lastSection = it.section;
            return (
              <div key={it.key}>
                {head && <div className="qs-section">{head}</div>}
                <div role="option" aria-selected={i === sel} className={cx("qs-item", i === sel && "on")} onMouseEnter={() => setSel(i)} onMouseDown={(e) => (e.preventDefault(), go(it))}>
                  <span className="qs-ico">{it.icon}</span>
                  <span className="qs-label">{it.label}</span>
                  <span className="qs-sub">{it.sub}</span>
                </div>
              </div>
            );
          })}
        </div>
        <div className="qs-foot">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> {tr("选择", "Select")}　<Kbd>Enter</Kbd> {tr("打开", "Open")}　<Kbd>Esc</Kbd> {tr("关闭", "Close")}
        </div>
      </div>
    </div>
  );
}

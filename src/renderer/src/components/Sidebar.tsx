import { useEffect, useState, type ReactNode } from "react";
import type { Group, ThemeMode } from "../../../shared/types.js";
import { selectGroup } from "../actions";
import { bridge, isMock } from "../bridge";
import { useApp } from "../store";
import { cx, fmtAgo, groupColor } from "../util";
import { Kbd, MOD_KEY, Skeleton } from "./common";
import { AppMark, ICard, IChevronRight, IMonitor, IMoon, IPhone, IPlug, IPlus, IRole, ISearch, ISnow, ISun } from "./icons";

export type GlobalPage = "providers" | "roles" | "cards" | "remote";

function GroupRow({ g, active }: { g: Group; active: boolean }) {
  const preview = useApp((s) => s.previews[g.id]);
  const unread = useApp((s) => s.unread[g.id] ?? 0);
  const live = useApp((s) => s.live[g.id]);
  const lastAt = useApp((s) => s.lastAt[g.id]);
  const running = live ? Object.values(live).filter((st) => st === "running" || st === "starting").length : 0;
  const sub = g.status === "archived" ? "已归档" : (preview ?? g.rootDir);
  return (
    <button className={cx("grp", active && "on", g.status === "archived" && "archived", unread > 0 && "has-unread")} onClick={() => void selectGroup(g.id)} title={g.rootDir} aria-current={active ? "page" : undefined}>
      <span className="grp-sq" style={{ background: groupColor(g.id) }}>
        {g.name.trim().charAt(0) || "群"}
        {running > 0 && <i className="grp-live" title={`${running} 位成员在干活`} />}
      </span>
      <span className="grp-text">
        <span className="grp-line">
          <span className="grp-name">{g.name}</span>
          {g.frozen && g.status === "active" && (
            <span className="grp-frozen" title="已急停冻结">
              <ISnow size={12} />
            </span>
          )}
          <span className="grow" />
          {running > 0 ? <span className="grp-running">{running} 在干活</span> : lastAt ? <time className="grp-time">{fmtAgo(lastAt)}</time> : null}
        </span>
        <span className="grp-line">
          <small className="grp-sub">{sub}</small>
          {unread > 0 && <span className="unread">{unread > 99 ? "99+" : unread}</span>}
        </span>
      </span>
    </button>
  );
}

export function Sidebar({ onNewGroup, onOpenPage, onSwitcher }: { onNewGroup: () => void; onOpenPage: (p: GlobalPage) => void; onSwitcher: () => void }) {
  const remoteOn = useApp((s) => s.remoteOn);
  const ready = useApp((s) => s.ready);
  const groups = useApp((s) => s.groups);
  const activeId = useApp((s) => s.activeGroupId);
  const [showArchived, setShowArchived] = useState(false);

  const active = groups.filter((g) => g.status === "active").sort((a, b) => b.createdAt - a.createdAt);
  const archived = groups.filter((g) => g.status !== "active").sort((a, b) => b.createdAt - a.createdAt);

  return (
    <aside className="side" aria-label="群">
      <div className="side-top">
        <div className="brand">
          <AppMark size={20} />
          <span>群匠</span>
          {isMock && (
            <span className="mock-tag" title="没有检测到 window.aiwg，正在用内存里的示例数据">
              示例
            </span>
          )}
        </div>
        <button className="icon-btn" onClick={onNewGroup} title="新建群" aria-label="新建群">
          <IPlus />
        </button>
      </div>
      <button className="side-search" onClick={onSwitcher}>
        <ISearch size={14} />
        <span>跳到群或话题</span>
        <Kbd>{MOD_KEY}</Kbd>
        <Kbd>K</Kbd>
      </button>

      <nav className="grp-list">
        <div className="side-label">进行中</div>
        {!ready &&
          [0, 1, 2].map((i) => (
            <div key={i} className="grp skel-row" aria-hidden="true">
              <Skeleton w={32} h={32} r={8} />
              <span className="grp-text">
                <Skeleton w={110} h={11} />
                <Skeleton w={150} h={10} />
              </span>
            </div>
          ))}
        {ready && active.length === 0 && (
          <div className="side-empty">
            <p>还没有进行中的群。</p>
            <button className="btn sm" onClick={onNewGroup}>
              <IPlus size={14} />
              新建群
            </button>
          </div>
        )}
        {active.map((g) => (
          <GroupRow key={g.id} g={g} active={g.id === activeId} />
        ))}
        {archived.length > 0 && (
          <>
            <button className={cx("side-label toggle", showArchived && "open")} onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
              <IChevronRight size={12} />
              已归档 <span className="count">{archived.length}</span>
            </button>
            {(showArchived || archived.some((g) => g.id === activeId)) && archived.map((g) => <GroupRow key={g.id} g={g} active={g.id === activeId} />)}
          </>
        )}
      </nav>

      <div className="side-foot">
        <button className="side-link" onClick={() => onOpenPage("providers")}>
          <IPlug />
          模型与接入
        </button>
        <button className="side-link" onClick={() => onOpenPage("roles")}>
          <IRole />
          角色库
        </button>
        <button className="side-link" onClick={() => onOpenPage("cards")}>
          <ICard />
          名片夹
        </button>
        <button className="side-link" onClick={() => onOpenPage("remote")} title="手机扫码，在手机上批准审批、确认派活、急停">
          <IPhone />
          手机审批
          {remoteOn && <span className="side-dot" title="已打开" />}
        </button>
        <ThemeSwitch />
      </div>
    </aside>
  );
}

const THEME_OPTS: { mode: ThemeMode; label: string; icon: ReactNode }[] = [
  { mode: "system", label: "跟随系统", icon: <IMonitor size={14} /> },
  { mode: "light", label: "日间", icon: <ISun size={14} /> },
  { mode: "dark", label: "夜间", icon: <IMoon size={14} /> },
];

/** 外观切换：跟随系统 / 日间 / 夜间。主进程改 nativeTheme 并记住，下次启动直接用。 */
function ThemeSwitch() {
  const [mode, setMode] = useState<ThemeMode | null>(null);
  useEffect(() => {
    void bridge.getTheme().then(setMode, () => setMode("system"));
  }, []);
  const pick = (m: ThemeMode) => {
    const prev = mode;
    setMode(m);
    bridge.setTheme(m).catch(() => setMode(prev));
  };
  return (
    <div className="theme-row">
      <span className="theme-label">外观</span>
      <div className="seg theme-seg" role="radiogroup" aria-label="外观">
        {THEME_OPTS.map((o) => (
          <button
            key={o.mode}
            role="radio"
            aria-checked={mode === o.mode}
            className={cx("seg-btn", mode === o.mode && "on")}
            onClick={() => pick(o.mode)}
            title={o.label}
            aria-label={o.label}
          >
            {o.icon}
          </button>
        ))}
      </div>
    </div>
  );
}

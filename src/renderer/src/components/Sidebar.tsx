import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Group, ThemeMode, ReleaseCheck } from "../../../shared/types.js";
import { selectGroup } from "../actions";
import { bridge, isMock } from "../bridge";
import { getLang, LANG_KEY, plural, tr, type Lang } from "../../../shared/i18n.js";
import { useApp } from "../store";
import { cx, fmtAgo, groupColor } from "../util";
import { Kbd, MOD_KEY, Modal, Skeleton } from "./common";
import { AppMark, ICard, IChevronRight, IMonitor, IMoon, IPhone, IPlug, IPlus, IRole, ISearch, ISnow, ISun } from "./icons";

export type GlobalPage = "providers" | "roles" | "cards" | "remote" | "team-presets";

function GroupRow({ g, active }: { g: Group; active: boolean }) {
  const preview = useApp((s) => s.previews[g.id]);
  const unread = useApp((s) => s.unread[g.id] ?? 0);
  const live = useApp((s) => s.live[g.id]);
  const lastAt = useApp((s) => s.lastAt[g.id]);
  const running = live ? Object.values(live).filter((st) => st === "running" || st === "starting").length : 0;
  const sub = g.status === "archived" ? tr("已归档", "Archived") : (preview ?? g.rootDir);
  return (
    <button className={cx("grp", active && "on", g.status === "archived" && "archived", unread > 0 && "has-unread")} onClick={() => void selectGroup(g.id)} title={g.rootDir} aria-current={active ? "page" : undefined}>
      <span className="grp-sq" style={{ background: groupColor(g.id) }}>
        {g.name.trim().charAt(0) || tr("群", "G")}
        {running > 0 && <i className="grp-live" title={tr(`${running} 位成员在干活`, `${plural(running, "member")} working`)} />}
      </span>
      <span className="grp-text">
        <span className="grp-line">
          <span className="grp-name">{g.name}</span>
          {g.frozen && g.status === "active" && (
            <span className="grp-frozen" title={tr("已急停冻结", "Frozen by emergency stop")}>
              <ISnow size={12} />
            </span>
          )}
          <span className="grow" />
          {running > 0 ? <span className="grp-running">{tr(`${running} 在干活`, `${running} working`)}</span> : lastAt ? <time className="grp-time">{fmtAgo(lastAt)}</time> : null}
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
    <aside className="side" aria-label={tr("群", "Groups")}>
      <div className="side-top">
        <div className="brand">
          <AppMark size={20} />
          <span>{tr("群匠", "CrewDesk")}</span>
          <VersionButton />
          {isMock && (
            <span className="mock-tag" title={tr("没有检测到 window.aiwg，正在用内存里的示例数据", "window.aiwg not found; using in-memory sample data")}>
              {tr("示例", "Sample")}
            </span>
          )}
        </div>
        <button className="icon-btn" onClick={onNewGroup} title={tr("新建群", "New group")} aria-label={tr("新建群", "New group")}>
          <IPlus />
        </button>
      </div>
      <button className="side-search" onClick={onSwitcher}>
        <ISearch size={14} />
        <span>{tr("跳到群或话题", "Jump to group or topic")}</span>
        <Kbd>{MOD_KEY}</Kbd>
        <Kbd>K</Kbd>
      </button>

      <nav className="grp-list">
        <div className="side-label">{tr("进行中", "Active")}</div>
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
            <p>{tr("还没有进行中的群。", "No active groups yet.")}</p>
            <button className="btn sm" onClick={onNewGroup}>
              <IPlus size={14} />
              {tr("新建群", "New group")}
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
              {tr("已归档", "Archived")} <span className="count">{archived.length}</span>
            </button>
            {(showArchived || archived.some((g) => g.id === activeId)) && archived.map((g) => <GroupRow key={g.id} g={g} active={g.id === activeId} />)}
          </>
        )}
      </nav>

      <div className="side-foot">
        <button className="side-link" onClick={() => onOpenPage("providers")}>
          <IPlug />
          {tr("模型与接入", "Models & providers")}
        </button>
        <button className="side-link" onClick={() => onOpenPage("roles")}>
          <IRole />
          {tr("角色库", "Roles")}
        </button>
        <button className="side-link" onClick={() => onOpenPage("cards")}>
          <ICard />
          {tr("名片夹", "Member cards")}
        </button>
        <button className="side-link" onClick={() => onOpenPage("team-presets")}>
          <ICard />
          {tr("团队预设", "Team presets")}
        </button>
        <button className="side-link" onClick={() => onOpenPage("remote")} title={tr("手机扫码，在手机上批准审批、确认派活、急停", "Scan with your phone to approve requests, confirm assignments and emergency-stop from there")}>
          <IPhone />
          {tr("手机审批", "Phone approvals")}
          {remoteOn && <span className="side-dot" title={tr("已打开", "On")} />}
        </button>
        <ThemeSwitch />
        <LangSwitch />
      </div>
    </aside>
  );
}

function VersionButton() {
  const [version, setVersion] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReleaseCheck>();
  const [failed, setFailed] = useState(false);
  useEffect(() => { void bridge.appVersion().then(setVersion, () => setVersion("?")); }, []);
  const check = async () => {
    setOpen(true);
    if (busy) return;
    setBusy(true);
    setFailed(false);
    setResult(undefined);
    try {
      setResult(await bridge.checkRelease());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const label = tr("检查更新", "Check for updates");
  const message = busy ? tr("正在查询 GitHub…", "Checking GitHub…")
    : result?.status === "newer" ? tr("有新版本可供下载", "An update is available")
    : result?.status === "ahead" ? tr("本机版本高于最新正式版", "Your version is ahead of the latest release")
    : result?.status === "current" ? tr("已是最新正式版", "You’re up to date")
    : result?.status === "error" && result.reason === "limit" ? tr("GitHub 请求次数已达上限，请稍后重试。", "GitHub rate limit reached. Try again later.")
    : result?.status === "error" && result.reason === "network" ? tr("无法连接 GitHub，请检查网络后重试。", "Couldn’t reach GitHub. Check your connection and retry.")
    : tr("暂时无法获取正式版信息，请稍后重试。", "Release information unavailable. Try again later.");
  return <>
    <button className="version-btn" title={label} aria-label={label} onClick={() => void check()}>{version ? "v" + version : label}</button>
    {open && createPortal(
      <Modal title={tr("群匠版本", "CrewDesk version")} onClose={() => setOpen(false)}
        footer={<>
          <button className="btn" disabled={busy} onClick={() => void check()}>{tr("重新检查", "Check again")}</button>
          {result?.status === "newer" && <button className="btn primary" onClick={() => { setOpen(false); void bridge.installUpdate(result.latest); }}>
            {tr("一键更新","Update now")}
          </button>}
          {result && <button className={result.status === "newer" ? "btn" : "btn primary"} onClick={() => void bridge.openReleasePage(result.url).catch(() => setFailed(true))}>
            {result.status === "newer" ? tr("前往 GitHub 下载", "Download on GitHub") : tr("打开发布页", "View releases")}
          </button>}
        </>}>
        <div className="version-row">{tr("本机版本", "Installed")} <code>v{version}</code></div>
        <div className="version-row">{tr("GitHub 最新正式版", "Latest on GitHub")} <code>{result && result.status !== "error" ? "v" + result.latest : "—"}</code></div>
        <p role="status" className="version-status">{message}</p>
        {result?.status === "newer" && <p className="muted">{tr("下载并校验后，等待全部任务空闲再自动重启。保留数据与配置，重启前可取消。","Downloads and verifies the update, then restarts when all tasks are idle. Data and settings are kept. Cancel before restart.")}</p>}
        {failed && result && <p role="alert">{tr("未能打开浏览器，请访问 ", "Could not open browser. Visit ")}{result.url}</p>}
      </Modal>, document.body)}
  </>;
}

const THEME_OPTS: { mode: ThemeMode; label: string; icon: ReactNode }[] = [
  { mode: "system", label: tr("跟随系统", "System"), icon: <IMonitor size={14} /> },
  { mode: "light", label: tr("日间", "Light"), icon: <ISun size={14} /> },
  { mode: "dark", label: tr("夜间", "Dark"), icon: <IMoon size={14} /> },
];

/** 中英切换：主进程记住（Hub 的群通知跟着变），界面整页重载换成新语言 */
function LangSwitch() {
  const lang = getLang();
  const pick = (l: Lang) => {
    if (l === lang) return;
    void bridge.setLang(l).then(() => {
      localStorage.setItem(LANG_KEY, l);
      location.reload();
    });
  };
  return (
    <div className="theme-row lang-row">
      <span className="theme-label">{tr("语言", "Language")}</span>
      <div className="seg theme-seg" role="radiogroup" aria-label={tr("语言", "Language")}>
        {([["zh", "中"], ["en", "EN"]] as const).map(([l, label]) => (
          <button key={l} role="radio" aria-checked={lang === l} className={cx("seg-btn", lang === l && "on")} onClick={() => pick(l)}
            title={l === "zh" ? "中文" : "English"} aria-label={l === "zh" ? "中文" : "English"}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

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
      <span className="theme-label">{tr("外观", "Appearance")}</span>
      <div className="seg theme-seg" role="radiogroup" aria-label={tr("外观", "Appearance")}>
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

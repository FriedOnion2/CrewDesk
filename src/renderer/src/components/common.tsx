import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MemberRuntime, UpdateNotice, InstallState } from "../../../shared/types.js";
import { bridge } from "../bridge";
import { getState, useApp } from "../store";
import { cx, providerFamily, STATE_LABEL, STATE_TONE, VENDOR_SHORT, type VendorFamily } from "../util";
import { IAlert, ICheck, ICopy, IInfo, IMore, IX } from "./icons";
import { tr } from "../../../shared/i18n.js";

/** 每家的小几何标记（不是任何公司的商标）：Claude 圆、Codex 菱形、AGY 三角、其他六边形 */
export function VendorGlyph({ family, size = 10 }: { family: VendorFamily; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true" className={cx("vglyph", `v-${family}`)}>
      {family === "claude" ? (
        <circle cx="5" cy="5" r="4" fill="currentColor" />
      ) : family === "codex" ? (
        <rect x="2.05" y="2.05" width="5.9" height="5.9" rx=".8" transform="rotate(45 5 5)" fill="currentColor" />
      ) : family === "agy" ? (
        <path d="M5 1.2 9.1 8.6H.9z" fill="currentColor" strokeLinejoin="round" />
      ) : (
        <path d="M5 .9 8.6 3v4L5 9.1 1.4 7V3z" fill="currentColor" />
      )}
    </svg>
  );
}

/** 接入方式标签：几何标记 + 短名 */
export function VendorTag({ providerId, label, full }: { providerId: string; label?: string; full?: boolean }) {
  const f = providerFamily(providerId);
  return (
    <span className="vtag" title={label ?? providerId}>
      <VendorGlyph family={f} />
      <span>{full && label ? label : VENDOR_SHORT[f] === "CLI" ? (label ?? providerId) : VENDOR_SHORT[f]}</span>
    </span>
  );
}

export function Avatar({ text, color, size = 32, providerId, human }: { text: string; color: string; size?: number; providerId?: string; human?: boolean }) {
  const r = size <= 20 ? 5 : size <= 28 ? 7 : 8;
  return (
    <span className={cx("av", human && "human")} style={{ width: size, height: size, borderRadius: r, fontSize: size <= 20 ? 10 : size <= 28 ? 12 : 13, background: human ? undefined : color }}>
      {text}
      {providerId && size >= 24 && (
        <span className="av-vendor">
          <VendorGlyph family={providerFamily(providerId)} size={size >= 32 ? 9 : 8} />
        </span>
      )}
    </span>
  );
}

export function StateDot({ state, label }: { state: MemberRuntime["state"]; label?: boolean }) {
  return (
    <span className={cx("st", `st-${STATE_TONE[state]}`)}>
      <i className="st-dot" />
      {label && <span>{STATE_LABEL[state]}</span>}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
  className,
  subtitle,
  noAutoFocus,
}: {
  noAutoFocus?: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
  subtitle?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !getState().confirm) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    const el = noAutoFocus ? null : box.current?.querySelector<HTMLElement>(".modal-body input:not([type=checkbox]):not([type=radio]),.modal-body textarea,.modal-body select");
    if (el) el.focus();
    else box.current?.focus();
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx("modal", wide && "wide", className)} ref={box} role="dialog" aria-modal="true" tabIndex={-1}>
        <div className="modal-head">
          <div className="modal-title">
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label={tr("关闭", "Close")} title={tr("关闭（Esc）", "Close (Esc)")}>
            <IX />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmHost() {
  const req = useApp((s) => s.confirm);
  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") req.resolve(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [req]);
  if (!req) return null;
  return (
    <div className="overlay top" onMouseDown={(e) => e.target === e.currentTarget && req.resolve(false)}>
      <div className="modal small confirm" role="alertdialog" aria-modal="true">
        <div className="confirm-body">
          <span className={cx("confirm-ico", req.danger && "danger")}>{req.danger ? <IAlert /> : <IInfo />}</span>
          <div>
            <h2>{req.title}</h2>
            <p className="pre-line">{req.message}</p>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={() => req.resolve(false)}>
            {req.cancelText}
          </button>
          <button className={cx("btn", req.danger ? "danger" : "primary")} autoFocus onClick={() => req.resolve(true)}>
            {req.okText}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx("toast", t.level)}>
          <span className="toast-ico">{t.level === "error" ? <IAlert /> : <ICheck />}</span>
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/** 启动时查到的更新（群匠新版本、Claude Code 太旧）：右下角的小卡片，关掉就不再出现，下次启动再查 */
export function UpdateNotices() {
  const [notices, setNotices] = useState<UpdateNotice[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    bridge.checkUpdates().then(setNotices, () => setNotices([]));
  }, []);
  const [install, setInstall] = useState<InstallState>({phase:"idle"});
  useEffect(() => {
    let live = true;
    const off = bridge.onInstallState(s => { live = false; setInstall(s); });
    void bridge.getInstallState().then(s => { if (live) setInstall(s); });
    return () => { live = false; off(); };
  }, []);
  if (!notices.length && install.phase === "idle") return null;
  const close = (id: string) => setNotices((ns) => ns.filter((n) => n.id !== id));
  return (
    <div className="update-notices" aria-live="polite">
      {install.phase !== "idle" && (
        <div className="update-notice" role="status">
          <div className="update-body">
            <strong>{tr("群匠更新", "CrewDesk update")} v{install.version}</strong>
            <p>{install.phase === "downloading" ? tr(`正在下载 ${install.percent}% · 空闲后自动重启`, `Downloading ${install.percent}% · Restarts when idle`) : install.message}</p>
            {install.phase !== "installing" && <button className="btn sm" onClick={() => void bridge.cancelUpdate()}>
              {install.phase === "error" ? tr("关闭","Dismiss") : tr("取消更新","Cancel update")}
            </button>}
          </div>
        </div>
      )}
      {notices.filter(n => install.phase === "idle" || !n.id.startsWith("app-")).map((n) => (
        <div key={n.id} className="update-notice" role="status">
          <span className="update-ico">
            <IInfo size={15} />
          </span>
          <div className="update-body">
            <p>{n.text}</p>
            {n.command && (
              <button
                className="update-cmd"
                title={tr("复制命令", "Copy command")}
                onClick={() => {
                  void navigator.clipboard.writeText(n.command!).then(() => setCopied(n.id));
                }}
              >
                <code>{n.command}</code>
                {copied === n.id ? <ICheck size={13} /> : <ICopy size={13} />}
              </button>
            )}
            {n.id.startsWith("app-") && <button className="btn sm primary" onClick={() => void bridge.installUpdate(n.id.slice(4))}>
              {tr("一键更新 · 空闲后重启","Update & restart when idle")}
            </button>}
            {n.action && (
              <button className="btn sm" onClick={() => void bridge.openReleasePage(n.action!.url)}>
                {n.action.label}
              </button>
            )}
          </div>
          <button className="update-x" aria-label={tr("关闭", "Close")} title={tr("关闭", "Close")} onClick={() => close(n.id)}>
            <IX size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

export type Tone = "ok" | "bad" | "warn" | "info" | "mute" | "accent";

export function Badge({ children, tone, title, dot }: { children: ReactNode; tone?: Tone; title?: string; dot?: boolean }) {
  return (
    <span className={cx("badge", tone)} title={title}>
      {dot && <i className="badge-dot" />}
      {children}
    </span>
  );
}

/** 点击打开的小菜单：点外面或 Esc 关闭 */
export function Menu({
  items,
  label = tr("更多操作", "More actions"),
  align = "right",
  trigger,
}: {
  items: ({ label: string; onClick: () => void; danger?: boolean; disabled?: boolean; icon?: ReactNode } | null | false)[];
  label?: string;
  align?: "left" | "right";
  trigger?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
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
    box.current?.querySelector<HTMLElement>(".menu button:not(:disabled)")?.focus();
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  const list = items.filter((x): x is Exclude<typeof x, null | false> => !!x);
  return (
    <div className="pop-anchor" ref={box}>
      <button className={cx("icon-btn sm", open && "on")} onClick={() => setOpen((o) => !o)} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}>
        {trigger ?? <IMore />}
      </button>
      {open && (
        <div
          className={cx("menu", align)}
          role="menu"
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const btns = [...(box.current?.querySelectorAll<HTMLButtonElement>(".menu button:not(:disabled)") ?? [])];
            const i = btns.indexOf(document.activeElement as HTMLButtonElement);
            btns[(i + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length]?.focus();
          }}
        >
          {list.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={cx(it.danger && "danger")}
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 分段选择：代替少量选项的下拉框 */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} role="radio" aria-checked={o.value === value} className={cx(o.value === value && "on")} disabled={disabled} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ w, h = 12, r = 4, className }: { w: number | string; h?: number; r?: number; className?: string }) {
  return <span className={cx("skel", className)} style={{ width: w, height: h, borderRadius: r }} />;
}

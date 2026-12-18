import type { Effort, GroupEvent, Member, MemberRuntime, PermissionTier, ProviderView, Role, TaskStatus } from "../../shared/types.js";
import { PERMISSION_ORDER } from "../../shared/types.js";
import { API_KIND_LABEL, isApiProviderId } from "../../shared/api-providers.js";
import { getLang, locale, tr } from "../../shared/i18n.js";

export const ALL_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max", "ultra"];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  todo: tr("待办", "To do"),
  doing: tr("进行中", "In progress"),
  blocked: tr("受阻", "Blocked"),
  review: tr("待评审", "In review"),
  done: tr("完成", "Done"),
};
export const TASK_STATUSES: TaskStatus[] = ["todo", "doing", "blocked", "review", "done"];

export const STATE_LABEL: Record<MemberRuntime["state"], string> = {
  starting: tr("启动中", "Starting"),
  idle: tr("空闲", "Idle"),
  running: tr("工作中", "Working"),
  queued: tr("排队中", "Queued"),
  error: tr("出错", "Error"),
  stopped: tr("待命", "Standby"),
};

/** 状态色调：对应 CSS 里的 .st-dot.<tone> */
export const STATE_TONE: Record<MemberRuntime["state"], "live" | "wait" | "idle" | "bad" | "off"> = {
  starting: "wait",
  idle: "idle",
  running: "live",
  queued: "wait",
  error: "bad",
  stopped: "off",
};

export const USER_COLOR = "var(--accent)";

/** 每家的几种深浅：同一家开多个成员时按加入顺序依次取色（深浅两套主题下白字都清楚） */
const SHADES: Record<"claude" | "codex" | "agy" | "other", string[]> = {
  claude: ["#c4653c", "#97482a", "#d98a62", "#7a3a20"],
  codex: ["#138a69", "#0b6650", "#2ba584", "#0a4f3e"],
  agy: ["#7b56c4", "#5c3d9e", "#9677d6", "#46307c"],
  other: ["#5f6670", "#4a5059", "#7a818b"],
};

export type VendorFamily = keyof typeof SHADES;

/** 每家的短名，用在小徽标里 */
export const VENDOR_SHORT: Record<VendorFamily, string> = { claude: "Claude", codex: "Codex", agy: "AGY", other: "CLI" };

export function providerFamily(providerId: string): VendorFamily {
  // 导入的 API 接入：id 是 api-xxxx，不按名字猜家族
  if (isApiProviderId(providerId)) return "other";
  const id = providerId.toLowerCase();
  if (id.includes("claude")) return "claude";
  if (id.includes("codex") || id.includes("openai")) return "codex";
  if (id.includes("agy") || id.includes("antigravity") || id.includes("gemini")) return "agy";
  return "other";
}

export function providerColor(providerId: string, index = 0): string {
  const list = SHADES[providerFamily(providerId)];
  return list[index % list.length] ?? "#5f6670";
}

/** 成员颜色：同一家的成员按加入顺序取不同深浅（已离群的也算，颜色才不会跳） */
export function memberColor(member: Pick<Member, "id" | "providerId">, members: Member[]): string {
  const same = members
    .filter((m) => m.providerId === member.providerId)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const idx = same.findIndex((m) => m.id === member.id);
  return providerColor(member.providerId, idx < 0 ? same.length : idx);
}

const CJK = /[㐀-鿿豈-﫿]/;

export function initials(name: string): string {
  const s = name.trim();
  if (!s) return "?";
  const first = s[0] ?? "?";
  if (CJK.test(first)) return first;
  const two = s.replace(/\s+/g, "").slice(0, 2);
  return two.charAt(0).toUpperCase() + two.slice(1).toLowerCase();
}

/** 群图标的底色：低饱和、两套主题都能用 */
const GROUP_SQ = ["#4b5563", "#3f5b7a", "#7a5640", "#3e6b58", "#6d4a72", "#6b6440", "#5a4f86", "#436a74"];
export function groupColor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return GROUP_SQ[h % GROUP_SQ.length] ?? "#4b5563";
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 只有时分，消息左侧悬停时显示 */
export function fmtHM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 完整时间：悬停提示用 */
export function fmtFull(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 相对时间：刚刚 / 5 分钟 / 3 小时 / 昨天 / 3/12 */
export function fmtAgo(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return tr("刚刚", "just now");
  if (diff < 3600_000) return tr(`${Math.floor(diff / 60_000)} 分钟`, `${Math.floor(diff / 60_000)}m`);
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return tr(`${Math.floor(diff / 3600_000)} 小时`, `${Math.floor(diff / 3600_000)}h`);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return tr("昨天", "Yesterday");
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 日期分隔线上的字 */
export function fmtDay(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return tr("今天", "Today");
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return tr("昨天", "Yesterday");
  if (getLang() === "en") {
    return d.getFullYear() === now.getFullYear()
      ? d.toLocaleDateString(locale(), { weekday: "short", month: "short", day: "numeric" })
      : d.toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" });
  }
  const wd = "日一二三四五六"[d.getDay()];
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 周${wd}` : `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function fmtTokens(n: number | undefined): string {
  const v = n ?? 0;
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `${(v / 1000).toFixed(v < 10_000 ? 1 : 0)}k`;
  return `${(v / 1_000_000).toFixed(1)}M`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const isImageName = (name: string, mime?: string): boolean => (mime ? mime.startsWith("image/") : /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name));

export function splitGlobs(text: string): string[] {
  return text
    .split(/[\n,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function errMsg(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e);
  // Electron 的 ipcRenderer.invoke 会在错误前加一段前缀
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "");
}

/** 内置角色的英文名（角色名本身存的是中文，切到英文界面时按 id 换成英文；自建角色照原样显示） */
const BUILTIN_ROLE_EN: Record<string, string> = {
  host: "Host",
  architect: "Architect",
  implementer: "Implementer",
  reviewer: "Reviewer",
  tester: "Tester",
  researcher: "Researcher",
  "ui-qa": "UI QA",
  writer: "Writer",
  "devils-advocate": "Devil's advocate",
  advisor: "Advisor",
  "bio-pipeline": "Bioinformatics pipeline",
  "bio-viz": "Scientific figures",
  "bio-stats-auditor": "Independent auditor",
  "bio-figure-qa": "Visual director",
  "delivery-qa": "Delivery manager",
};

/** 界面上显示的角色名：英文界面下内置角色换成英文名 */
export function roleLabel(role: Pick<Role, "id" | "name" | "builtin">): string {
  if (getLang() === "en" && role.builtin) return BUILTIN_ROLE_EN[role.id] ?? role.name;
  return role.name;
}

/** 几个角色用「、」连起来；一个都没选时显示手写的定位 */
export function roleName(roles: Role[], roleIds: string[], roleExtra = ""): string {
  if (roleIds.length === 0) {
    const t = roleExtra.trim();
    return t ? tr(`手写：${t.length > 14 ? `${t.slice(0, 14)}…` : t}`, `Custom: ${t.length > 14 ? `${t.slice(0, 14)}…` : t}`) : tr("手写", "Custom");
  }
  return roleIds
    .map((id) => {
      const r = roles.find((x) => x.id === id);
      return r ? roleLabel(r) : tr(`未知角色（${id}）`, `Unknown role (${id})`);
    })
    .join(tr("、", ", "));
}

/** 几个角色里建议权限最高的那个 */
export function suggestedTierFor(roles: Role[], roleIds: string[]): PermissionTier | undefined {
  let best: PermissionTier | undefined;
  for (const id of roleIds) {
    const t = roles.find((r) => r.id === id)?.suggestedTier;
    if (t && (!best || PERMISSION_ORDER.indexOf(t) > PERMISSION_ORDER.indexOf(best))) best = t;
  }
  return best;
}

export function providerLabel(providers: ProviderView[], providerId: string): string {
  return providers.find((p) => p.id === providerId)?.label ?? providerId;
}

/** 下拉框、按钮里的接入名：导入的 API 接入带上格式，如「DeepSeek · OpenAI 兼容 API」 */
/** 没装的 CLI（刷新过、一个模型都没拿到）不能拉人；还没刷新完的先当能用 */
export function providerUsable(p: ProviderView): boolean {
  return !p.loaded || p.models.length > 0;
}

export function providerOptionLabel(p: ProviderView): string {
  return p.api ? `${p.label} · ${API_KIND_LABEL[p.api.kind]} API` : p.label;
}

export function memberName(members: Member[], memberId: string | null): string {
  if (memberId === null) return tr("你", "You");
  return members.find((m) => m.id === memberId)?.name ?? tr("未知成员", "Unknown member");
}

export function eventPreview(ev: GroupEvent, members: Member[] | null): string {
  const who = ev.memberId === null ? tr("你", "You") : members ? memberName(members, ev.memberId) : "";
  const p = ev.payload as unknown as Record<string, unknown>;
  let text = "";
  if (ev.kind === "message" && p.recalledAt) return tr("你撤回了一条消息", "You recalled a message");
  if (ev.kind === "message" || ev.kind === "system") {
    text = String(p.text ?? "");
    const files = (p.attachments as { name: string }[] | undefined) ?? [];
    if (files.length) text = tr(`${text} [附件] ${files.map((f) => f.name).join("、")}`, `${text} [Attachment] ${files.map((f) => f.name).join(", ")}`).trim();
  } else if (ev.kind === "artifact") text = tr(`[产物] ${String(p.title ?? "")}`, `[Artifact] ${String(p.title ?? "")}`);
  else if (ev.kind === "approval") text = tr(`[审批] ${String(p.action ?? "")}`, `[Approval] ${String(p.action ?? "")}`);
  else if (ev.kind === "discussion") text = tr(`[讨论] ${String(p.question ?? "")}`, `[Discussion] ${String(p.question ?? "")}`);
  else return "";
  // 预览只要纯文字：Markdown 链接和图片只留文字部分
  text = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_#>]+/g, "")
    .replace(/\s+/g, " ");
  return ev.kind === "system" || ev.kind === "discussion" ? text : who ? tr(`${who}：${text}`, `${who}: ${text}`) : text;
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/** 简单 glob：** 跨目录，* 不跨目录，? 单字符 */
export function globMatch(path: string, glob: string): boolean {
  const p = path.replace(/\\/g, "/");
  let re = "";
  const g = glob.replace(/\\/g, "/").trim();
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        re += ".*";
        i++;
        if (g[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(p) || (g.endsWith("/") && p.startsWith(g));
}

/** 长路径只留最后几段，前面用 … 代替（完整路径放 title 里） */
export function shortPath(p: string, max = 48): string {
  if (p.length <= max) return p;
  const sep = p.includes("\\") ? "\\" : "/";
  const parts = p.split(/[\\/]/).filter(Boolean);
  let out = "";
  for (let i = parts.length - 1; i >= 0; i--) {
    const next = parts[i] + (out ? sep + out : "");
    if (next.length + 2 > max && out) break;
    out = next;
  }
  return `…${sep}${out}`;
}

/** 去掉 CLI 包在外面的 shell 壳：Codex 在 Windows 上报的是 `"…powershell.exe" -Command "…"`，里面的引号和反斜杠还转义过一次 */
export function prettyCommand(cmd: string): string {
  let c = cmd.trim();
  const unquote = (s: string) => {
    // Codex 拼出来的引号不一定成对（会出现 "…' 这种），首尾各去一个就好
    const t = s.trim();
    if (t.length < 2 || (t[0] !== '"' && t[0] !== "'")) return t;
    return t.slice(1, t.at(-1) === '"' || t.at(-1) === "'" ? -1 : undefined);
  };
  const ps = /^"?[^"\s]*?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-\w+\s+)*?-Command\s+([\s\S]+)$/i.exec(c);
  if (ps) c = unquote(ps[1]!).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  const sh = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(c);
  if (sh) c = unquote(sh[1]!);
  const cmdc = /^cmd(?:\.exe)?\s+\/[cC]\s+([\s\S]+)$/.exec(c);
  if (cmdc) c = cmdc[1]!;
  return c;
}

/** 成员工作区里的绝对路径只留项目内的相对部分 */
export function prettyPath(p: string): string {
  const m = /[\\/](?:ro|rw)-[0-9a-f-]{8,}[\\/](.+)$/i.exec(p);
  return m ? m[1]!.replace(/\\/g, "/") : p;
}

/**
 * 「带上我的插件、MCP 和技能」实际意味着什么：按接入方式如实说明（SPEC #5 #16）。
 * 不只继承能力，也继承你写的行为规则；精简模式也不是每家都能完全隔离。
 */
export function setupDisclosure(providerId: string, inherit: boolean): string {
  if (providerId === "claude") {
    return inherit
      ? tr(
          "Claude 会加载你的用户、项目和本地设置：插件、MCP、技能，也包括你写在 CLAUDE.md 和 settings 里的规则和权限设置。成员的行为可能因此和你单独用 Claude Code 时一样带着这些习惯。",
          "Claude loads your user, project and local settings: plugins, MCP servers and skills, plus the rules and permission settings in your CLAUDE.md and settings files. The member may carry the same habits as when you use Claude Code yourself.",
        )
      : tr("精简：不读你的任何 Claude 设置和 MCP，只有群聊工具。", "Minimal: reads none of your Claude settings or MCP servers; only the group chat tools.");
  }
  if (providerId === "codex") {
    return inherit
      ? tr(
          "Codex 会读你的 ~/.codex：config.toml 里的模型和沙箱设置、MCP、插件，以及 AGENTS.md 里的规则。",
          "Codex reads your ~/.codex: model and sandbox settings in config.toml, MCP servers, plugins, and the rules in AGENTS.md.",
        )
      : tr(
          "精简：优先给成员一个独立的 Codex 配置目录（连 AGENTS.md 都不读；Windows 上沙箱用 unelevated，部分需要管理员权限的命令可能会失败）。做不到时（比如用 ChatGPT 账号登录）退回部分隔离：插件和 MCP 关掉，但仍会读你的 ~/.codex/AGENTS.md，工作日志里会提示。",
          "Minimal: the member gets its own Codex config directory where possible (not even AGENTS.md is read; on Windows the sandbox runs unelevated, so some commands that need admin rights may fail). When that isn't possible (e.g. signed in with a ChatGPT account) it falls back to partial isolation: plugins and MCP are off, but your ~/.codex/AGENTS.md is still read, and the work log says so.",
        );
  }
  if (providerId === "agy") {
    return inherit
      ? tr("Antigravity 会用你本机的全局配置和 MCP。", "Antigravity uses your machine's global config and MCP servers.")
      : tr(
          "Antigravity 目前做不到配置隔离：勾不勾都会读你本机的全局配置，这里只是不额外加东西。",
          "Antigravity can't isolate its config yet: it reads your machine's global config either way; unchecking only means nothing extra is added.",
        );
  }
  return inherit
    ? tr("会带上这个 CLI 在本机的个人配置，包括其中的规则。", "Brings along this CLI's personal config on this machine, including its rules.")
    : tr("尽量不带个人配置；能隔离到什么程度取决于这个 CLI。", "Leaves out personal config where possible; how well it isolates depends on the CLI.");
}

/** 话题的显示名：默认话题存的是「主线」（数据，也写进成员提示），英文界面显示 Main；讨论话题去掉「讨论：」前缀用 stripDiscussion */
export function topicLabel(name: string | undefined): string {
  if (name === undefined || name === "主线") return tr("主线", "Main");
  return name;
}

/** 讨论话题名去掉前缀（中英两种都认） */
export function stripDiscussion(name: string): string {
  return name.replace(/^(讨论[：:]|Discussion:)\s*/, "");
}

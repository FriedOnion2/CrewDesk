import type { ClaudeInstall } from "../adapters/claude-bin.js";
import { compareVersions, STDIN_MCP_MIN } from "../adapters/claude-bin.js";
import { tr } from "../shared/i18n.js";
import type { UpdateNotice, ReleaseCheck } from "../shared/types.js";

export const RELEASES_PAGE = "https://github.com/FriedOnion2/CrewDesk/releases";
/** 仓库改名前的地址：GitHub 会跳到新仓库，老版本弹的卡片里还是它 */
const LEGACY_RELEASES_PAGE = "https://github.com/FriedOnion2/ai-workgroup/releases";
export const LATEST_API = "https://api.github.com/repos/FriedOnion2/CrewDesk/releases/latest";

/** 「去下载」只放行群匠自己的发布页 */
export function isReleasePage(url: unknown): url is string {
  return (
    typeof url === "string" && [RELEASES_PAGE, LEGACY_RELEASES_PAGE].some((p) => url === p || url.startsWith(p + "/"))
  );
}

export interface UpdateCheckDeps {
  appVersion: string;
  fetch?: typeof fetch;
  /** 找本机的 Claude Code；没装就抛错（这时不提示，「接入」页会写明原因） */
  claude?: () => Promise<ClaudeInstall>;
  timeoutMs?: number;
}

/** 每次启动查一次：群匠有没有新版、你的 Claude Code 是不是比群匠适配的旧。查不到（离线、限流）就什么都不说。 */
export async function checkForUpdates(deps: UpdateCheckDeps): Promise<UpdateNotice[]> {
  const [app, claude] = await Promise.all([appNotice(deps).catch(() => null), claudeNotice(deps).catch(() => null)]);
  return [app, claude].filter((n): n is UpdateNotice => n !== null);
}

async function appNotice(deps: UpdateCheckDeps): Promise<UpdateNotice | null> {
  const result = await checkRelease(deps);
  if (result.status !== "newer") return null;
  const { latest, url } = result;
  return {
    id: `app-${latest}`,
    text: tr(
      `群匠有新版本 v${latest}（你现在用的是 v${deps.appVersion}）`,
      `CrewDesk v${latest} is available (you're on v${deps.appVersion})`,
    ),
    action: { label: tr("去下载", "Download"), url },
  };
}

export function stableVersion(tag: unknown): string {
  return typeof tag === "string" && /^v?\d{1,9}\.\d{1,9}\.\d{1,9}$/i.test(tag) ? tag.replace(/^v/i, "") : "";
}

export function releaseDifference(latest: string, version: string): number {
  const current = version.split("+")[0]!;
  return compareVersions(latest, current.split("-")[0]!) || (current.includes("-") ? 1 : 0);
}

export async function checkRelease(deps: UpdateCheckDeps): Promise<ReleaseCheck> {
  const error = (reason: "network" | "limit" | "unavailable"): ReleaseCheck => ({
    status: "error",
    reason,
    url: RELEASES_PAGE,
  });
  try {
    const res = await (deps.fetch ?? fetch)(LATEST_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "CrewDesk" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
    });
    if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0"))
      return error("limit");
    if (!res.ok) return error("unavailable");
    const rel = (await res.json()) as { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean };
    const latest = stableVersion(rel?.tag_name);
    if (!latest || rel.draft || rel.prerelease) return error("unavailable");
    const url = isReleasePage(rel.html_url) ? rel.html_url : RELEASES_PAGE;
    const diff = releaseDifference(latest, deps.appVersion);
    return { status: diff > 0 ? "newer" : diff < 0 ? "ahead" : "current", latest, url };
  } catch (e) {
    return error(e instanceof SyntaxError ? "unavailable" : "network");
  }
}

/**
 * 只在必须走兼容方式（低于 STDIN_MCP_MIN）时提示：stable 渠道常常比 SDK 自带的版本晚几个小版本，
 * 那种差距不影响使用，每次启动都提醒反而烦。
 */
async function claudeNotice(deps: UpdateCheckDeps): Promise<UpdateNotice | null> {
  if (!deps.claude) return null;
  const cc = await deps.claude();
  if (!cc.version || !cc.legacyMcp) return null;
  return {
    id: `claude-${cc.version}`,
    text: tr(
      `你的 Claude Code 是 ${cc.version}，比较旧（群匠要 ${STDIN_MCP_MIN} 起），先用兼容方式连它。建议在终端运行下面的命令更新：`,
      `Your Claude Code is ${cc.version}, which is old (CrewDesk needs ${STDIN_MCP_MIN} or later), so CrewDesk connects to it in compatibility mode. To update, run this in a terminal:`,
    ),
    command: "claude update",
  };
}

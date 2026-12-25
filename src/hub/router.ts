// 纯逻辑：@ 解析、谁会被唤醒、跳数限制、负责范围匹配。不碰进程和数据库，方便单测。
import type { Member, Topic } from "../shared/types.js";

/** @ 全体的写法 */
const EVERYONE = ["所有人", "全体", "all", "everyone"];

export interface MentionTarget {
  /** 可以 @ 的名字：成员名，或接入方式名（@Codex 叫醒这一家全部成员） */
  name: string;
  memberIds: string[];
}

/** 当前话题里可以 @ 的目标：成员名 + 接入方式名 + 全体 */
export function mentionTargets(members: Member[], providerLabels: ReadonlyMap<string, string>): MentionTarget[] {
  const active = members.filter((m) => !m.removed);
  const targets: MentionTarget[] = active.map((m) => ({ name: m.name, memberIds: [m.id] }));
  const byProvider = new Map<string, string[]>();
  for (const m of active) byProvider.set(m.providerId, [...(byProvider.get(m.providerId) ?? []), m.id]);
  const taken = new Set(targets.map((t) => t.name.toLowerCase()));
  for (const [providerId, ids] of byProvider) {
    for (const label of new Set([providerId, providerLabels.get(providerId) ?? providerId])) {
      if (taken.has(label.toLowerCase())) continue; // 成员名优先
      taken.add(label.toLowerCase());
      targets.push({ name: label, memberIds: ids });
    }
  }
  for (const word of EVERYONE) targets.push({ name: word, memberIds: active.map((m) => m.id) });
  return targets;
}

/** 去掉代码块、行内代码和引用行（> 开头）：这些地方的 @ 是在引用或举例，不是叫人 */
export function stripQuoted(text: string): string {
  return text
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n");
}

/**
 * 正文里的 @ 怎么算：
 * - all：全算（用户消息）
 * - filtered：跳过代码和引用（成员用 post_message 发的、只聊天成员的代发）
 * - none：不算，只认显式 mentions（有群工具的成员被代发的最后回答，里面的 @ 多半是在叙述）
 */
export type BodyMentions = "all" | "filtered" | "none";

/**
 * 从文本里找出 @ 到的目标（不区分大小写，长名字优先，名字后面必须是空白、标点或结尾）。
 * 另外合并 post_message 里显式给的 mentions。
 */
export function parseMentions(text: string, targets: MentionTarget[], explicit: string[] = [], body: BodyMentions = "all"): MentionTarget[] {
  const sorted = [...targets].sort((a, b) => b.name.length - a.name.length);
  const found = new Map<string, MentionTarget>();
  const lower = body === "none" ? "" : (body === "filtered" ? stripQuoted(text) : text).toLowerCase();
  for (let i = lower.indexOf("@"); i !== -1; i = lower.indexOf("@", i + 1)) {
    // 邮箱之类（@ 前面紧挨着字母数字）不算 @
    if (i > 0 && /[a-z0-9._%+-]/.test(lower.charAt(i - 1))) continue;
    const rest = lower.slice(i + 1);
    const hit = sorted.find((t) => rest.startsWith(t.name.toLowerCase()) && isBoundary(rest.charAt(t.name.length)));
    if (hit) found.set(hit.name.toLowerCase(), hit);
  }
  for (const raw of explicit) {
    const name = raw.replace(/^@/, "").trim().toLowerCase();
    const hit = targets.find((t) => t.name.toLowerCase() === name);
    if (hit) found.set(name, hit);
  }
  return [...found.values()];
}

function isBoundary(ch: string): boolean {
  return ch === "" || /[\s,.;:!?，。；：！？、)\]）】」』"'`~]/.test(ch);
}

export interface WakeDecision {
  /** 要唤醒的成员 id */
  wake: string[];
  /** 被 @ 了但因为跳数用完没唤醒的成员 id（它们下次醒来时在增量里看到） */
  suppressed: string[];
  /** 被唤醒那一轮的跳数 */
  hops: number;
}

/**
 * 一条发言之后唤醒谁。
 * - 人类消息（hops 0）：唤醒 @ 到的成员；谁都没 @ 时唤醒主持人（有的话）。
 * - 成员发言（hops ≥ 1）：唤醒它 @ 的其他成员，唤醒那一轮的跳数是 hops+1，超过 hopLimit 就不唤醒。
 * 只唤醒当前话题里的成员。
 */
export function decideWakes(input: {
  authorId: string | null;
  hops: number;
  hopLimit: number;
  mentioned: MentionTarget[];
  topic: Topic;
  members: Member[];
  hostMemberId: string | null;
}): WakeDecision {
  const inTopic = new Set(
    input.members.filter((m) => !m.removed && (input.topic.memberIds === null || input.topic.memberIds.includes(m.id))).map((m) => m.id),
  );
  const ids = new Set<string>();
  for (const t of input.mentioned) for (const id of t.memberIds) if (inTopic.has(id) && id !== input.authorId) ids.add(id);
  const nextHops = input.hops + 1;
  if (input.authorId === null) {
    // 不 @ 时：话题里只有一个成员（私聊）就给它，否则交给主持人
    if (ids.size === 0 && input.topic.memberIds?.length === 1 && inTopic.size === 1) ids.add([...inTopic][0]!);
    else if (ids.size === 0 && input.hostMemberId && inTopic.has(input.hostMemberId)) ids.add(input.hostMemberId);
    return { wake: [...ids], suppressed: [], hops: nextHops };
  }
  if (nextHops > input.hopLimit) return { wake: [], suppressed: [...ids], hops: nextHops };
  return { wake: [...ids], suppressed: [], hops: nextHops };
}

/** 简单 glob：** 跨目录，* 不跨目录，? 单字符；路径统一用 / */
export function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        re += ".*";
        i++;
        if (g[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]]/g, "\\$&");
  }
  // 写成目录（以 / 结尾）时匹配目录下所有文件
  if (g.endsWith("/")) re += ".*";
  return new RegExp(`^${re}$`, "i");
}

export function inScope(path: string, globs: string[]): boolean {
  if (globs.length === 0) return true;
  const p = path.replace(/\\/g, "/");
  return globs.some((g) => globToRegExp(g).test(p));
}

/** 两个成员的负责范围是否可能重叠（粗判：任一 glob 的固定前缀互为前缀） */
export function scopesOverlap(a: string[], b: string[]): boolean {
  // 没声明范围就是整个仓库，和谁都重叠
  if (a.length === 0 || b.length === 0) return true;
  const prefix = (g: string) => g.replace(/\\/g, "/").replace(/^\.\//, "").split(/[*?]/)[0]!.toLowerCase();
  return a.some((x) => b.some((y) => prefix(x).startsWith(prefix(y)) || prefix(y).startsWith(prefix(x))));
}

/** 同组共享目录的写入轮次按范围排队。不能越过更早的冲突请求，以免大范围任务饿死。 */
export class WriteCoordinator {
  private entries: { groupId: string; scope: string[]; grant?: () => void }[] = [];

  acquire(groupId: string, scope: string[]): Promise<() => void> {
    return new Promise((resolve) => {
      const entry = {
        groupId, scope,
        grant: () => resolve(() => {
          const i = this.entries.indexOf(entry);
          if (i < 0) return;
          this.entries.splice(i, 1);
          this.pump();
        }),
      };
      this.entries.push(entry);
      this.pump();
    });
  }

  /** 关掉「协调共享目录写入」时，立刻放行本组所有正在等锁的成员 */
  releaseGroup(groupId: string): void {
    const waiting = this.entries.filter((e) => e.groupId === groupId && e.grant);
    this.entries = this.entries.filter((e) => e.groupId !== groupId);
    for (const e of waiting) {
      const grant = e.grant;
      e.grant = undefined;
      grant?.();
    }
  }

  private pump(): void {
    this.entries.forEach((entry, i) => {
      if (!entry.grant || this.entries.slice(0, i).some((old) =>
        old.groupId === entry.groupId && scopesOverlap(old.scope, entry.scope))) return;
      entry.grant();
      entry.grant = undefined;
    });
  }
}

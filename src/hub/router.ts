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

/**
 * 从文本里找出 @ 到的目标（不区分大小写，长名字优先，名字后面必须是空白、标点或结尾）。
 * 另外合并 post_message 里显式给的 mentions。
 */
export function parseMentions(text: string, targets: MentionTarget[], explicit: string[] = []): MentionTarget[] {
  const sorted = [...targets].sort((a, b) => b.name.length - a.name.length);
  const found = new Map<string, MentionTarget>();
  const lower = text.toLowerCase();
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
    if (ids.size === 0 && input.hostMemberId && inTopic.has(input.hostMemberId)) ids.add(input.hostMemberId);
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
  const prefix = (g: string) => g.replace(/\\/g, "/").split(/[*?]/)[0]!.toLowerCase();
  return a.some((x) => b.some((y) => prefix(x).startsWith(prefix(y)) || prefix(y).startsWith(prefix(x))));
}

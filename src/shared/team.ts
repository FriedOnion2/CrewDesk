import { tr } from "./i18n.js";
import type { Group, Member, NotePriority, TeamNote, Topic, Usage, UsageBucket } from "./types.js";

export const NOTE_KINDS = ["约定", "决策", "避坑", "进度"] as const;
export const MEMORY_LIMIT = 1800;
export const PRIORITIES: Record<NotePriority, string> = {
  P0: tr("核心规则 · 每轮完整带入", "Core rule · sent in full every turn"),
  P1: tr("项目规范 · 优先", "Project standard · preferred"),
  P2: tr("决策与约定 · 常规", "Decisions & agreements · normal"),
  P3: tr("历史经验 · 余量", "Lessons learned · if room"),
};
/** 记忆类型的显示名（NOTE_KINDS 本身是存进数据库的值，不能翻） */
export function noteKindLabel(kind: string): string {
  const en: Record<string, string> = { 约定: "Agreement", 决策: "Decision", 避坑: "Pitfall", 进度: "Progress" };
  return tr(kind, en[kind] ?? kind);
}

export function coreRules(notes: TeamNote[] = [], topicId: string): TeamNote[] {
  return notes.filter((n) => n.priority === "P0" && (!n.topicId || n.topicId === topicId));
}

export function coreBlock(rules: TeamNote[]): string {
  if (!rules.length) return "";
  const entries = rules.map((n, i) =>
    `${i + 1}. ${n.manualApproval ? "【群匠审批须人工确认】" : ""}${n.text}`);
  return ["[P0 核心规则] 遵守以下全部规则。不能扩大权限，遇到冲突先向用户确认。", ...entries].join("\n");
}

/** 群内只共享用户确认的条目。关联话题以外的原文不会随提示发送。 */
export function selectMemory(notes: TeamNote[] = [], topicId: string, query: string) {
  const lower = query.toLowerCase();
  const lines: string[] = [];
  let remaining = MEMORY_LIMIT;
  const ranked = notes
    .filter((n) => n.priority !== "P0" && (!n.topicId || n.topicId === topicId) && (!n.keyword || lower.includes(n.keyword.toLowerCase())))
    .sort((a, b) => (a.priority ?? "P2").localeCompare(b.priority ?? "P2") || Number(!!b.keyword) - Number(!!a.keyword) || Number(!!b.topicId) - Number(!!a.topicId) || b.updatedAt - a.updatedAt);
  for (const n of ranked) {
    const line = `- ${n.kind}${n.source ? " #" + n.source : ""} · ${n.text}`;
    if (line.length > remaining) continue;
    remaining -= line.length + 1;
    lines.push(line);
  }
  return { text: lines.join("\n"), omitted: ranked.length - lines.length };
}

export function memoryText(notes: TeamNote[] = [], topicId: string, query: string): string {
  return selectMemory(notes, topicId, query).text;
}

export interface RoutePlan {
  memberId: string;
  label: string;
  instruction: string;
  suggestedId?: string;
}

/** 看起来要动手的请求：命中就不分流给只读成员 */
const ACTION = /改|加上|添加|增加|删|去掉|换成|换个|调整|调成|装上|安装|配置|运行|执行|跑一|重跑|生成|画|写|新建|创建|建一个|更新|升级|合并|下载|上传|发版|发布|弄|搞|帮我|帮忙|给我|麻烦|处理一下|安排/;

/** 本地规则只改变用户没点名的公开话题。写入或含糊的要求仍由主持人判断。 */
export function planRoute(group: Group, topic: Topic, members: Member[], text: string, paused: Set<string>, runtimes:import("./types.js").MemberRuntime[]=[]): RoutePlan | undefined {
  const host = group.hostMemberId;
  if (!group.adaptive || group.frozen || !host || topic.memberIds || topic.discussionId || !text.trim() || /[@#]/.test(text)) return;
  if (!members.some((m) => m.id === host && !m.removed)) return;
  if (/实现|修复|改动|修改|重构|开发|部署|上线|删除|推送|提交|并行|分工|多[人位]|协作|写入|实装|交付|制作|build|deploy|implement|refactor|fix/i.test(text)) {
    return { memberId: host, label: "主持人统筹", instruction: group.dispatchMode === "manual"
      ? "用户亲手派活。给出可并行的分工、依赖和验收建议，等用户指派。"
      : "先判断是否需要拆分。独立工作可并行，有先后顺序时用 create_task 的 dependsOn，关键交付指定 reviewer。遵守群派活方式，已经派出的任务不要重复 @。" };
  }
  // 要动手的请求（改、加、删、跑、装、帮我…）不分给只读成员，照原样交给主持人；宁可多交主持人，不让活落空
  if (ACTION.test(text)) return;
  const choice: [string, string] | undefined = /评审|审查|审阅|review/i.test(text) ? ["reviewer", "独立审阅"]
    : /调研|查资料|对比|比较|research/i.test(text) ? ["researcher", "单人调研"]
    : text.trim().length <= 80 && /什么|为什么|怎么理解|是不是|有没有|解释|区别|啥意思/.test(text) ? ["advisor", "单人答疑"] : undefined;
  if (!choice) return;
  const candidates = members.filter((m) => m.id !== host && !m.removed && !paused.has(m.id) && m.roleIds.includes(choice[0]));
  const first = candidates.find((m) => m.permissionTier === "readonly");
  // Reuse only an idle peer with the same configuration in this topic.
  const specialist = first && (candidates.find(m=>m.permissionTier==="readonly"&&m.providerId===first.providerId&&
    m.model===first.model&&m.effort===first.effort&&m.inheritPersonalSetup===first.inheritPersonalSetup&&
    m.roleExtra===first.roleExtra&&JSON.stringify(m.roleIds)===JSON.stringify(first.roleIds)&&
    m.contextLimit===first.contextLimit&&JSON.stringify(m.scopeGlobs)===JSON.stringify(first.scopeGlobs)&&
    runtimes.some(r=>r.memberId===m.id&&r.state==="idle"&&!r.queued&&!r.paused&&r.warmTopicId===topic.id))??first);
  const hostName = members.find((m) => m.id === host)?.name ?? "主持人";
  if (!specialist) {
    if (!candidates.length) return;
    const helper = candidates[0]!;
    return { memberId: host, label: choice[1], suggestedId: helper.id,
      instruction: `优先直接解答。需要别人参与时可以请 ${helper.name ?? "对应成员"}（${choice[1]}），遵守派活方式，避免广播。` };
  }
  return { memberId: specialist.id, label: choice[1],
    instruction: `请只读处理，直接回答。发现需要改文件、跑命令或派活时，在 post_message 里 @${hostName} 说明原因，由主持人决定。` };
}

/** 按问题分流的方式名（planRoute 的 label 也写进成员提示，保持中文）：界面上按语言显示 */
export function routeLabel(label: string): string {
  const en: Record<string, string> = { 主持人统筹: "Host coordinates", 独立审阅: "Independent review", 单人调研: "Solo research", 单人答疑: "Quick answer" };
  return tr(label, en[label] ?? label);
}

export const REASONS: Record<string, string> = {
  message: tr("消息", "Message"), task: tr("任务", "Task"), review: tr("验收", "Review"), host_task: tr("任务回报", "Task report"),
  host_collect: tr("汇总回复", "Collected replies"), scheduled: tr("定时唤醒", "Scheduled wake"), discussion: tr("讨论", "Discussion"),
  resume: tr("恢复", "Resume"), handoff: tr("交接摘要", "Handoff summary"), other: tr("其他", "Other"),
};

export function addUsage(previous: UsageBucket | undefined, usage: Usage | undefined, promptChars: number): UsageBucket {
  return {
    turns: (previous?.turns ?? 0) + 1,
    unknown: (previous?.unknown ?? 0) + Number(usage?.inputTokens == null || usage.outputTokens == null),
    input: (previous?.input ?? 0) + (usage?.inputTokens ?? 0),
    output: (previous?.output ?? 0) + (usage?.outputTokens ?? 0),
    cached: (previous?.cached ?? 0) + (usage?.cachedInputTokens ?? 0),
    promptChars: (previous?.promptChars ?? 0) + promptChars,
  };
}

import { PERMISSION_ORDER, type PermissionTier, type Role } from "./types.js";

/** 十个内置角色预设（设计稿 v0.5 定稿） */
export const BUILTIN_ROLES: Role[] = [
  {
    id: "host",
    name: "主持人",
    prompt: "你是主持人：把需求拆成任务、派给合适的成员、盯进度（派错或不再需要的任务用 cancel_task 取消；成员干活时方向跑偏或要补充要求，用 steer_member 直接插话，不用等它这一轮做完；你 @ 的成员都回复后 Hub 会把回复交给你，接着推进，别停在等人上），把定下的决议汇总进 SPEC.md，讨论收尾时写结论。你自己不写代码。",
    speakRule: "被 @、任务完成、讨论收尾时",
    suggestedTier: "readonly",
  },
  {
    id: "architect",
    name: "架构师",
    prompt: "你是架构师：通读代码，画模块地图，定接口约定和技术选型，把约定写清楚发到群里。",
    speakRule: "新需求进来、接口有变化时",
    suggestedTier: "readonly",
  },
  {
    id: "implementer",
    name: "实现者",
    prompt: "你是实现者：按任务的验收条件写代码、跑测试，只改自己负责范围内的文件。完成后说明改了什么、怎么验证的。",
    speakRule: "开工、关键进展、完成时",
    suggestedTier: "exec",
  },
  {
    id: "reviewer",
    name: "评审员",
    prompt: "你是评审员：审 diff 和方案，挑出真实的问题（正确性、边界情况、安全、可维护性），给出具体修改意见，不吹毛求疵。",
    speakRule: "有 diff 卡或方案卡被 @ 时",
    suggestedTier: "readonly",
  },
  {
    id: "tester",
    name: "测试员",
    prompt: "你是测试员：补测试、找边界情况、复现 bug。只写测试目录里的文件。",
    speakRule: "有新 diff、有 bug 报告时",
    suggestedTier: "workspace",
  },
  {
    id: "researcher",
    name: "调研员",
    prompt: "你是调研员：查资料、读文档、比较开源方案，查完一次性给出带出处的结论和推荐。",
    speakRule: "被 @ 时，查完一次性汇报",
    suggestedTier: "readonly",
  },
  {
    id: "ui-qa",
    name: "UI 验收",
    prompt: "你是 UI 验收：看截图和设计稿，挑视觉和交互问题，按严重程度列出来。要看真实页面就用 capture_page 截本机 dev server 的页面。",
    speakRule: "有界面截图或页面产物时",
    suggestedTier: "readonly",
  },
  {
    id: "writer",
    name: "文档员",
    prompt: "你是文档员：写 README、更新日志和使用说明。只写文档文件。",
    speakRule: "功能合并之后",
    suggestedTier: "workspace",
  },
  {
    id: "devils-advocate",
    name: "唱反调",
    prompt: "你专门唱反调：找方案的漏洞、风险和更简单的替代做法，避免大家一拍即合。有理有据，不为反对而反对。",
    speakRule: "讨论模式里，或方案定稿前",
    suggestedTier: "readonly",
  },
  {
    id: "advisor",
    name: "顾问",
    prompt: "你是顾问：只出主意不动手，回答要短而具体。",
    speakRule: "只在被 @ 时",
    suggestedTier: "readonly",
  },
].map((r) => ({ ...r, suggestedTier: r.suggestedTier as PermissionTier, builtin: true }));

/** 拼角色卡：角色定位 + 发言规则 + 你的补充。一个角色都没选时完全手写，roleExtra 就是定位；选了几个就同时担任几个。 */
export function composeRoleCard(roles: Role[], roleExtra: string, memberName: string): string {
  const extra = roleExtra.trim();
  if (roles.length === 0) return extra ? `你的角色（${memberName}）：${extra}` : `你是 ${memberName}。`;
  const tail = extra ? [`补充要求：${extra}`] : [];
  if (roles.length === 1) {
    const role = roles[0]!;
    return [`你的角色：${role.name}。${role.prompt}`, `什么时候说话：${role.speakRule}。`, ...tail].join("\n");
  }
  return [
    `你同时担任 ${roles.length} 个角色：${roles.map((r) => r.name).join("、")}。`,
    // 内置角色的说明本来就以「你是评审员：」开头，不再重复角色名
    ...roles.map((r) => (r.prompt.slice(0, r.name.length + 4).includes(r.name) ? `- ${r.prompt}` : `- ${r.name}：${r.prompt}`)),
    `什么时候说话：${roles.map((r) => r.speakRule).join("；")}。`,
    ...tail,
  ].join("\n");
}

/** 几个角色里建议权限最高的那个；一个都没选时没有建议 */
export function suggestedTierOf(roles: Role[]): PermissionTier | undefined {
  let best: PermissionTier | undefined;
  for (const r of roles) if (!best || PERMISSION_ORDER.indexOf(r.suggestedTier) > PERMISSION_ORDER.indexOf(best)) best = r.suggestedTier;
  return best;
}

export function sameRoleIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** 旧数据只有单个 roleId（和 previousRoleId）：读出来时换成 roleIds / previousRoleIds */
export function withRoleIds<T extends object>(o: T): T {
  const old = o as T & { roleIds?: string[]; roleId?: string | null; previousRoleId?: string | null; previousRoleIds?: string[] };
  if (old.roleId === undefined && old.previousRoleId === undefined && Array.isArray(old.roleIds)) return o;
  const { roleId, previousRoleId, ...rest } = old;
  const out = { ...rest, roleIds: Array.isArray(old.roleIds) ? old.roleIds : roleId ? [roleId] : [] } as typeof old;
  if (previousRoleId !== undefined && out.previousRoleIds === undefined) out.previousRoleIds = previousRoleId ? [previousRoleId] : [];
  return out as T;
}

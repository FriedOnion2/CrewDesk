import type { PermissionTier, Role } from "./types.js";

/** 十个内置角色预设（设计稿 v0.5 定稿） */
export const BUILTIN_ROLES: Role[] = [
  {
    id: "host",
    name: "主持人",
    prompt: "你是主持人：把需求拆成任务、派给合适的成员、盯进度，把定下的决议汇总进 SPEC.md，讨论收尾时写结论。你自己不写代码。",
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
    prompt: "你是 UI 验收：看截图和设计稿，挑视觉和交互问题，按严重程度列出来。",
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

/** 拼角色卡：角色定位 + 发言规则 + 你的补充。roleId 为 null 时完全手写，roleExtra 就是定位。 */
export function composeRoleCard(role: Role | undefined, roleExtra: string, memberName: string): string {
  const extra = roleExtra.trim();
  if (!role) return extra ? `你的角色（${memberName}）：${extra}` : `你是 ${memberName}。`;
  return [
    `你的角色：${role.name}。${role.prompt}`,
    `什么时候说话：${role.speakRule}。`,
    ...(extra ? [`补充要求：${extra}`] : []),
  ].join("\n");
}

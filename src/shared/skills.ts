export interface SkillInfo {
  id: string;
  name: string;
  source: string;
  version: string;
  description: string;
  hash: string;
  status: "ready" | "missing" | "invalid" | "linked" | "large" | "dependency";
  command?: string;
}
export interface SkillRule {
  id: string;
  name: string;
  hash: string;
  version: string;
  roles: string[];
  members: string[];
  exclude: string[];
}
export function applies(rule: SkillRule, member: { id: string; roleIds: string[] }) {
  return !rule.exclude.includes(member.id) && (rule.members.includes(member.id) ||
    member.roleIds.some(id => rule.roles.includes(id)));
}
export function skillHint(rules: SkillRule[] | undefined, member: Parameters<typeof applies>[1],graphEnabled=false) {
  const names = rules?.filter(r => applies(r, member)).map(r => r.name);
  const graph=graphEnabled&&names?.includes("graphify");
  const other=names?.filter(name=>!graph||name!=="graphify");
  return (graph?'项目关系用 read_context(graph="符号或路径")，核对源码。':"")+
    (other?.length ? `[可选技能] ${other.join(",")}，按需 member_guide(skill="名称",page=1)。` : "");
}

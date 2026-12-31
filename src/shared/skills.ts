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
  const reach=names?.includes("agent-reach");
  const other=names?.filter(name=>(!graph||name!=="graphify")&&name!=="agent-reach");
  const figures=names?.some(n=>/^diagram-design(-zh)?$/.test(n));
  return (figures?'论文图交付白底蓝橙独立SVG和源数据；技能名加 /scatter、/heatmap 或 /flowchart 读分图规范。':"")+
    (graph?'项目关系用 read_context(graph="符号或路径")，核对源码。':"")+
    (reach?'公开调研单用 read_context(research="list")，可填 pubmed:词/epmc:词/verify:PMID或DOI|题名(可选)/web:词/github:词/repo:作者/仓库/#编号:页。勿发私密数据。':"")+
    (other?.length ? `[可选技能] ${other.join(",")}，按需 member_guide(skill="名称",page=1)。` : "");
}

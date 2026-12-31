export type GraphAction = "enable" | "refresh" | "query" | "disable";
export interface GraphPoint { name:string; file:string; line:string }
export interface GraphLink { from:GraphPoint; to:GraphPoint; relation:string; confidence:string; at:string }
export interface GraphResult {
  version:string; revision:string; files:number; covered:number; bytes:number;
  nodes:number; edges:number; skipped:number; warnings:string[];
  reused:boolean; astHits:number; built:number; ms:number;
  hits:GraphPoint[]; links:GraphLink[]; more:boolean; message:string;
  cacheHit:boolean; queries:number; repeat:number;
}
export function graphText(g:GraphResult) {
  const point=(p:GraphPoint)=>p.name+"@"+p.file+":"+p.line;
  const lines=[`[Graphify #${g.revision} 覆盖${g.covered}/${g.files} 跳过${g.skipped} · 静态线索，须核源码]`];
  if(g.warnings.length) lines.push("注意 "+g.warnings.join("；").slice(0,160));
  if(g.message) lines.push(g.message);
  const evidence=[...g.hits.map(point),...g.links.map(e=>`${point(e.from)} -${e.relation}[${e.confidence}]→ ${point(e.to)} (${e.at})`)];
  let more=g.more;
  for(const line of evidence) {
    if(lines.join("\n").length+line.length>1650){more=true;break;}
    lines.push(line);
  }
  if(more) lines.push("已截断，请按具体文件或函数名缩小范围。");
  return lines.join("\n");
}

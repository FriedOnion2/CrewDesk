import { useState } from "react";
import { hub } from "../actions";
import { tr } from "../../../shared/i18n.js";
import { applies } from "../../../shared/skills.js";
import type { GroupSnapshot } from "../../../shared/types.js";
import type { GraphAction,GraphPoint,GraphResult } from "../../../shared/graph.js";
import "../graph.css";

export function ProjectGraph({snap,assign}:{snap:GroupSnapshot;assign:()=>void}) {
  const {group:g}=snap;
  const [query,edit]=useState("");
  const [busy,setBusy]=useState(false);
  const [data,show]=useState<GraphResult|null>(null);
  const [error,fail]=useState("");
  const [last,setLast]=useState("");
  const rule=g.skillRules?.find(r=>r.name==="graphify");
  const names=snap.members.filter(m=>!m.removed&&rule&&applies(rule,m)).map(m=>m.name);
  async function run(action:GraphAction,q=""){
    if(busy)return;
    setBusy(true); fail(""); show(null);
    try{
      const result=await hub("projectGraph",g.id,action,q);
      setLast(q);
      show(result);
    }catch(e){fail(String(e));}finally{setBusy(false);}
  }
  function point(p:GraphPoint) {
    return <button className="graph-point" disabled={busy} title={p.file+" "+p.line} onClick={()=>{
      const q=p.file+"#"+p.name; const term=q.length<=160?q:p.name; edit(term); void run("query",term);
    }}><b>{p.name}</b><small>{p.file} {p.line}</small></button>;
  }
  return <div className="project-graph">
    <div className="team-row">
      <h3>Graphify · {tr("项目知识图谱","Project graph")}</h3>
      <span className="hint">{g.graphEnabled?tr("本群已开启","Enabled"):tr("未开启","Off")}</span>
      <button className="btn sm primary" disabled={busy||g.frozen} onClick={()=>void run(g.graphEnabled?"refresh":"enable")}>
        {busy?tr("核对文件中…","Checking files…"):g.graphEnabled?tr("刷新索引","Refresh"):tr("开启并建图","Enable and build")}
      </button>
      {g.graphEnabled&&<button className="btn sm" disabled={busy} onClick={()=>void run("disable")}>{tr("关闭并清除缓存","Disable & clear")}</button>}
    </div>
    <div className="hint">{tr("本地解析代码与 Markdown，不执行项目脚本。跳过常见数据、结果目录和链接。查询时按文件内容更新，分支不同则分开索引。","Local static analysis of code and Markdown. Skips common data/output folders and links. Content changes and branches are checked at query time.")}</div>
    <div className="team-row">
      <button className="btn sm" onClick={assign}>{tr("分配 Graphify","Assign Graphify")}</button>
      <span>{tr("已分配","Assigned")} · {names.join("、")||tr("暂无成员","None")}</span>
    </div>
    <div className="hint">{tr("成员查询时会把匹配的名称、关系和相对位置发给成员模型。敏感子目录放置 .graphify-ignore 可排除。","Queries send matching labels, relationships and locations to the member’s model. Exclude sensitive subfolders with .graphify-ignore.")}</div>
    {g.graphEnabled&&<form className="team-row" onSubmit={e=>{e.preventDefault();if(query.trim())void run("query",query.trim());}}>
      <input type="search" maxLength={160} aria-label={tr("查询图谱","Graph query")} placeholder={tr("函数、文件、in:函数、out:函数 或 A -> B","Symbol, file, in:name, out:name or A -> B")} value={query} onChange={e=>edit(e.target.value)}/>
      <button className="btn sm primary" disabled={busy||!query.trim()}>{tr("查关系","Search")}</button>
    </form>}
    {error&&<div role="alert">{error}</div>}
    {g.graphEnabled&&data&&<>
      <div className="graph-metrics">
        {[[tr("文件覆盖","Files"),data.covered+"/"+data.files],[tr("节点","Nodes"),data.nodes],[tr("关系","Edges"),data.edges],[tr("重复查询命中","Repeat hits"),data.repeat+"/"+data.queries]].map(([label,value])=>
          <div key={label}><small>{label}</small><b>{value}</b></div>)}
      </div>
      <div className="hint">Graphify {data.version} · #{data.revision} · {data.ms} ms · {data.cacheHit?tr("结果复用","Query hit"):data.reused?tr("索引复用","Index hit"):tr("复用语法缓存 ","AST hits ")+data.astHits} · {tr("跳过","Skipped")} {data.skipped}</div>
      {data.warnings.map(w=><div role="alert" key={w}>{w}</div>)}
      {last&&<h3>{last} · {tr("静态线索，请核对源码","Static results, verify source")}</h3>}
      {data.message&&<div>{data.message}</div>}
      <div className="team-row">{data.hits.map((p,i)=><div key={i}>{point(p)}</div>)}</div>
      {data.links.map((e,i)=><div key={i} className="graph-edge">
        {point(e.from)}<span>{e.relation} →<small>{e.confidence}</small><small>{e.at}</small></span>{point(e.to)}
      </div>)}
      {data.more&&<div className="hint">{tr("仅列部分匹配，请用更具体的名称查询。","Partial matches. Narrow your search.")}</div>}
    </>}
  </div>;
}

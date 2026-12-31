import "../skills.css";
import { lazy, Suspense, useEffect, useState } from "react";
import type { GroupSnapshot } from "../../../shared/types.js";
import { applies, type SkillInfo, type SkillRule } from "../../../shared/skills.js";
import { tr } from "../../../shared/i18n.js";
import { hub } from "../actions";
import { useApp } from "../store";
import { roleLabel, roleName } from "../util";

const ResearchPanel=lazy(()=>import("./ResearchPanel"));
const research: Record<string,string[]> = {
  "Codex/graphify":["bio-pipeline","architect"],
  "Agents/agent-reach":["researcher"],
  "Agents/diagram-design":["bio-viz","bio-figure-qa"],
  "Codex/diagram-design-zh":["bio-viz","bio-figure-qa"],
  "Codex/humanizer":["writer"],
  "Codex/technical-writing":["writer","delivery-qa"],
  "Codex/code-review":["reviewer","bio-stats-auditor"],
};
const labels = {
  ready:tr("可读","Readable"), missing:tr("缺失","Missing"), linked:tr("已跳过链接","Link skipped"),
  invalid:tr("无效或不可读","Invalid or unreadable"), large:tr("超过 256 KB","Over 256 KB"),
  dependency:tr("缺少命令","CLI missing"), changed:tr("版本待确认","Review update"),
  assigned:tr("已分配","Assigned"),
};

export function SkillCenter({snap,initial=""}:{snap:GroupSnapshot;initial?:string}) {
  const [items,setItems]=useState<SkillInfo[]>([]);
  const [loading,setLoading]=useState(true);
  const [revision,refresh]=useState(0);
  const [library,setLibrary]=useState(false);
  const [query,search]=useState(initial);
  const [filter,selectFilter]=useState("all");
  const [id,select]=useState("");
  const [error,fail]=useState("");
  const rules=snap.group.skillRules??[];
  useEffect(()=>{
    let live=true;
    setLoading(true);
    fail("");
    void hub("scanSkills").then(data=>{ if(live) setItems(data); })
      .catch(e=>{if(live)fail(String(e));}).finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[revision]);
  const rows=[...items];
  for(const r of rules) if(!items.some(x=>x.id===r.id))
    rows.push({...r,status:"missing",source:r.id.split("/")[0]!,hash:"",description:""});
  const rule=(x:SkillInfo)=>rules.find(r=>r.id===x.id);
  function status(x:SkillInfo) {
    if(x.status!=="ready") return x.status;
    const r=rule(x);
    return !r?"ready":r.hash===x.hash?"assigned":"changed";
  }
  const issue=(x:SkillInfo)=>!["assigned","ready"].includes(status(x));
  const filters=[["all",tr("全部","All"),rows.length],["assigned",tr("已分配","Assigned"),rules.length],
    ["issues",tr("需处理","Issues"),rows.filter(issue).length]] as const;
  const visible=rows.filter(x=>(filter==="all" || (filter==="assigned"?rule(x):issue(x))) &&
    (x.id+" "+x.name+" "+x.description).toLowerCase().includes(query.trim().toLowerCase()));
  const selected=visible.find(x=>x.id===id)??visible[0];
  if(library)return <Suspense fallback={<span>…</span>}><ResearchPanel snap={snap} back={()=>setLibrary(false)}/></Suspense>;
  return <div className="skills">
    <div className="team-row">
      <input type="search" aria-label={tr("搜索技能","Search skills")} value={query} onChange={e=>search(e.target.value)}
        placeholder={tr("搜索名称、用途或来源","Find by name, use or source")}/>
      {!loading&&!rows.some(x=>x.name==="agent-reach")&&<button className="btn sm" onClick={()=>setLibrary(true)}>{tr("文献检索","Literature")}</button>}
      {filters.map(([key,label,n])=><button key={key} className="btn sm" aria-pressed={filter===key}
        onClick={()=>selectFilter(key)}>{label} {n}</button>)}
      <button className="btn sm" disabled={loading} onClick={()=>refresh(v=>v+1)}>{loading?tr("检测中…","Scanning…"):tr("重新检测","Refresh")}</button>
    </div>
    {error && <div role="alert">{error}</div>}
    {!loading && (selected ? <div className="skills-grid">
      <div className="skills-list" key={filter+query}>
        {visible.map(x=><button key={x.id} aria-pressed={x===selected} onClick={()=>select(x.id)}>
          <strong>{x.name}</strong><small>{x.source} · <span className={issue(x)?"skill-warn":""}>{labels[status(x)]}</span></small>
        </button>)}
      </div>
      <SkillEditor key={selected.id+JSON.stringify(rule(selected))+revision} snap={snap} item={selected} rule={rule(selected)} />
    </div> : <p className="hint">{tr("没有匹配的技能","No matching skills")}</p>)}
    <div className="hint">{tr("仅扫描本机 Codex、Agents、Claude、Antigravity 的用户技能目录。按需读取可能把技能正文发给成员的模型。仅控制群匠提供的技能，不改变原生 CLI 权限或已读历史。","Scans local user skill folders only. Reading sends text to the member’s model. Applies to CrewDesk delivery only, not native CLI access or prior context.")}</div>
  </div>;
}

function SkillEditor({snap,item,rule}:{snap:GroupSnapshot;item:SkillInfo;rule?:SkillRule}) {
  const [researchOpen,openResearch]=useState(false);
  const roles=useApp(s=>s.roles);
  const members=snap.members.filter(m=>!m.removed);
  const [draft,set]=useState<SkillRule>({id:item.id,name:item.name,version:item.version,hash:item.hash,
    roles:rule?.roles.filter(id=>roles.some(r=>r.id===id))??[],
    members:rule?.members.filter(id=>members.some(m=>m.id===id))??[],
    exclude:rule?.exclude.filter(id=>members.some(m=>m.id===id))??[]});
  const [busy,wait]=useState(false);
  const [error,fail]=useState("");
  const changed=rule && rule.hash!==item.hash && item.status==="ready";
  const suggested=roles.filter(r=>r.builtin && research[item.id]?.includes(r.id));
  const active=members.filter(m=>applies(draft,m));
  async function save(clear=false) {
    wait(true);
    try {await hub("assignSkill",snap.group.id,item.id,clear?null:draft);fail("");}
    catch(e){fail(String(e));} finally {wait(false);}
  }
  if(researchOpen)return <Suspense fallback={<span>…</span>}><ResearchPanel snap={snap} back={()=>openResearch(false)}/></Suspense>;
  return <section className="skill-editor">
    <div className="skill-details">
    <div className="team-row"><h3>{item.name}</h3>
      {item.name==="agent-reach"&&<button className="btn sm" onClick={()=>openResearch(true)}>{tr("团队调研","Team research")} →</button>}
    </div>
    {/^diagram-design(-zh)?$/.test(item.name)&&<p className="hint">{tr("文件预览内可打开独立 SVG、内嵌 SVG 的 HTML 或差异表，按版宽导出 SVG、PDF 和 PNG。","Preview SVG, HTML with inline SVG or a differential expression table in Files to export at print width.")}</p>}
    <div className="hint">{item.id} {item.version} {item.hash && " · #"+item.hash.slice(0,10)} · {labels[item.status]} {item.command && " · "+item.command}</div>
    {item.description && <p>{item.description}</p>}
    {changed && <p className="skill-warn">{tr("正文已变化，暂停读取。原版本","Reading paused. Previous version")} {rule.version} #{rule.hash.slice(0,10)}</p>}
    <div className="team-row"><h3>{tr("按角色自动分配","Assign by role")}</h3>
      {suggested.length>0 && <button className="btn sm" onClick={()=>set({...draft,roles:[...new Set([...draft.roles,...suggested.map(r=>r.id)])]})}>
        {tr("＋ 科研建议","＋ Research")} · {suggested.map(roleLabel).join(" / ")}
      </button>}
    </div>
    <div className="team-row">{roles.map(r=><button className="btn sm" key={r.id} aria-pressed={draft.roles.includes(r.id)}
      onClick={()=>set({...draft,roles:draft.roles.includes(r.id)?draft.roles.filter(id=>id!==r.id):[...draft.roles,r.id]})}>{roleLabel(r)}</button>)}</div>
    <h3>{tr("成员例外","Member overrides")}</h3>
    {members.map(m=><label className="skill-member" key={m.id}><span>{m.name} <small>{roleName(roles,m.roleIds,m.roleExtra)}</small></span>
      <select value={draft.members.includes(m.id)?"yes":draft.exclude.includes(m.id)?"no":"auto"} onChange={e=>{
        const update=(ids:string[],value:string)=>e.target.value===value?[...ids,m.id]:ids.filter(id=>id!==m.id);
        set({...draft,members:update(draft.members,"yes"),exclude:update(draft.exclude,"no")});
      }}>
        <option value="auto">{tr("跟随角色","By role")} · {m.roleIds.some(r=>draft.roles.includes(r))?tr("开","On"):tr("关","Off")}</option>
        <option value="yes">{tr("指定使用","Include")}</option><option value="no">{tr("排除此人","Exclude")}</option>
      </select></label>)}
    </div>
    <div className="skill-save">
      <div className="hint">{tr("分配预览","Recipients")} · {active.map(m=>m.name).join("、")||tr("暂无成员","None")}</div>
      {error && <div role="alert">{error}</div>}
      <div className="team-row">
        <button className="btn sm primary" disabled={busy||item.status!=="ready"||(!draft.roles.length&&!draft.members.length)||!!rule && !changed && (["roles","members","exclude"] as const).every(k=>rule[k].length===draft[k].length && rule[k].every(id=>draft[k].includes(id)))}
          onClick={()=>void save()}>{changed?tr("确认新版本并保存","Accept update"):tr("保存分配","Save")}</button>
        {rule && <button className="btn sm" disabled={busy} onClick={()=>void save(true)}>{tr("解除分配","Unassign")}</button>}
      </div>
    </div>
  </section>;
}

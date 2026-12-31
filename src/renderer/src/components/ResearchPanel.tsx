import {useEffect,useState} from "react";
import type {GroupSnapshot} from "../../../shared/types.js";
import type {ResearchMode,ResearchResult} from "../../../shared/research.js";
import {tr} from "../../../shared/i18n.js";
import {confirmDialog,hub,toast} from "../actions";
import {useApp} from "../store";
import {copyText} from "./Markdown";

const modes:Record<ResearchMode,string>={
  papers:tr("PubMed 定向","PubMed site"),github:tr("GitHub 搜索","GitHub search"),
  repo:tr("仓库说明","Repository"),web:tr("公开网页","Public web"),
};

export default function ResearchPanel({snap,back}:{snap:GroupSnapshot;back:()=>void}){
  const active=useApp(s=>s.activeTopicId);
  const topic=snap.topics.find(t=>t.id===active);
  return <div className="reach-panel">
    <div className="team-row"><button className="btn sm" onClick={back}>← {tr("技能分配","Assignment")}</button>
      <strong>{tr("团队调研","Team research")} · {topic?.name}</strong></div>
    {topic?<Library key={topic.id} group={snap.group.id} topic={topic.id} frozen={!!snap.group.frozen}/>:tr("请先选择话题","Select a topic first")}
  </div>;
}

function Library({group,topic,frozen}:{group:string;topic:string;frozen:boolean}){
  const [mode,choose]=useState<ResearchMode>("papers");
  const [term,edit]=useState("");
  const [result,show]=useState<ResearchResult>();
  const [busy,wait]=useState(true);
  const [label,setLabel]=useState("");
  const [error,fail]=useState("");
  useEffect(()=>{
    let live=true;
    void hub("topicResearch",group,topic,"list").then(r=>{if(live)show(r)})
      .catch(e=>{if(live)fail(String(e))}).finally(()=>{if(live)wait(false)});
    return ()=>{live=false};
  },[group,topic]);
  const input=mode+":"+term.trim();
  async function run(request:string,refresh=false){
    if(busy)return;
    if(request==="clear"&&!await confirmDialog({title:tr("清空本话题资料？","Clear this topic’s sources?"),
      message:tr("成员将无法按编号继续查阅。已发送的聊天记录保留。","Cached IDs will stop working. Existing messages stay."),danger:true}))return;
    wait(true);fail("");
    try{
      const r=await hub("topicResearch",group,topic,request,refresh);
      show(r);setLabel(request==="list"||request==="clear"?"":request);
    }catch(e){fail(String(e))}
    finally{wait(false)}
  }
  return <>
    <form className="team-row" onSubmit={e=>{e.preventDefault();if(!frozen&&term.trim())void run(input)}}>
      <select value={mode} aria-label={tr("渠道","Channel")} onChange={e=>choose(e.target.value as ResearchMode)}>
        {Object.entries(modes).map(([key,name])=><option key={key} value={key}>{name}</option>)}
      </select>
      <input type="search" maxLength={180} aria-label={tr("公开检索词","Public query")} placeholder={mode==="repo"?"owner/repo":tr("只输入公开关键词","Public keywords only")} value={term} onChange={e=>edit(e.target.value)}/>
      <button className="btn sm primary" disabled={busy||frozen||!term.trim()}>{tr("检索","Search")}</button>
    </form>
    <small>{mode==="papers"||mode==="web"?tr("由 Exa 搜索公开网页，检索摘录不代表全文。","Exa web search returns excerpts."):tr("使用公开 GitHub API。","Uses the public GitHub API.")}
      {tr(" 请勿输入患者或项目私密信息。仅本话题共享，缓存 12 小时。"," No sensitive data. Shared in this topic for 12 hours.")}</small>
    <div className="team-row">
      <button className="btn sm" disabled={busy} onClick={()=>void run("list")}>{tr("话题资料","Topic library")}</button>
      {label===input&&<button className="btn sm" disabled={busy||frozen} onClick={()=>void run(input,true)}>{tr("重新联网","Refresh online")}</button>}
      <button className="btn sm" disabled={busy} onClick={()=>void run("clear")}>{tr("清空","Clear")}</button>
    </div>
    {busy&&<small role="status">{tr("获取资料中…","Loading…")}</small>}
    {error&&<div role="alert">{error}</div>}
    {result&&<small className="reach-status">{label?(result.cached?tr("缓存命中","Cache hit"):tr("联网结果","Online")):tr("最近资料","Recent")}
      {" · "}{result.items.length}{label?" · "+label:""}{result.omitted>0&&tr(" · 未列出 "," · Omitted ")+result.omitted}</small>}
    {result?.items.map(c=><section key={c.id}>
      <strong>{c.title}</strong>
      <small>#{c.id} · {modes[c.mode]} {c.date} · {tr("获取于","Retrieved")} {new Date(c.fetched).toLocaleString()}</small>
      <div className="reach-url">{c.url}</div>
      <details><summary>{tr("查看摘录","View excerpt")}</summary>
        <p>{c.excerpt||tr("只有标题与链接","Metadata only")}{c.clipped&&tr("…（已截断）","… (truncated)")}</p>
      </details>
      <button className="btn sm" onClick={async()=>{if(await copyText([c.title,c.author,c.date,c.url,tr("获取于 ","Retrieved ")+new Date(c.fetched).toISOString().slice(0,10)].filter(Boolean).join(" · ")))toast(tr("已复制来源","Source copied"),"info")}}>{tr("复制来源","Copy citation")}</button>
    </section>)}
  </>;
}

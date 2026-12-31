import {literature,reference} from "./literature.js";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {access,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {delimiter,isAbsolute,join} from "node:path";
import type {Citation,ResearchMode,ResearchResult} from "../shared/research.js";
import type {Store} from "./store.js";

type Request={mode:ResearchMode;term:string;backend:string;args:string[]};
type Entry={topic:string;key:string;at:number;items:Citation[];omitted:number};
type Allowed=()=>Promise<boolean>;
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const tidy=(s:unknown,n:number)=>typeof s==="string"?s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g," ").replace(/\s+/g," ").trim().slice(0,n):"";
const ttl=12*3600*1000;

export function researchRequest(input:string):Request {
  const m=/^(pubmed|epmc|verify|papers|web|github|repo):(.+)$/u.exec(input);
  if(!m)throw Error("请用 pubmed:词、epmc:词、verify:PMID或DOI、web:检索词、github:关键词 或 repo:作者/仓库");
  const mode=m[1] as ResearchMode, term=m[2]!.trim().replace(/ +/g," ");
  const limit=["pubmed","epmc","verify"].includes(mode)?512:180;
  if(!term||term.length>limit||/\p{Cf}/u.test(term)||term.startsWith("-")||tidy(term,limit)!==term||
    /(?:[\\@]|:\/\/|(?:^|\s)(?:[A-Za-z]:|\/|~\/)|\b(?:bearer|password|api[_-]?key|access[_-]?token)\b|gh[pousr]_|sk-[A-Za-z0-9]{12})/i.test(term))
    throw Error("请使用简短的公开检索词，勿含文件路径、账号、凭据或隐私信息");
  if(mode==="verify")reference(term);
  if(["pubmed","epmc","verify"].includes(mode))
    return {mode,term,backend:mode==="verify"?"PubMed + Europe PMC":mode==="pubmed"?"PubMed":"Europe PMC",args:[]};
  if(mode==="repo"&&!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9._-]{0,99}$/i.test(term))
    throw Error("仓库格式为 owner/repo");
  const gh=mode==="repo"||mode==="github";
  const backend=gh?"github-api":"exa";
  const query=mode==="papers"?"site:pubmed.ncbi.nlm.nih.gov "+term:term;
  const args=mode==="repo"?["github","read",term]:[gh?"github":"web","search",query,"--limit","4"];
  return {mode,term:query,backend,args:[...args,"--backend",backend,"--timeout","20"]};
}

// One isolated, non-interactive CLI process per approved cache miss. Never pass the project cwd.
export async function runReach(req:Request,signal:AbortSignal) {
  let exe="";
  for(const folder of (process.env.PATH??"").split(delimiter).filter(isAbsolute)){
    const candidate=join(folder,process.platform==="win32"?"agent-reach.exe":"agent-reach");
    try{await access(candidate);exe=candidate;break;}catch{continue}
  }
  if(!exe)throw Error("未找到 agent-reach 命令，请检查安装和 PATH");
  const dir=await mkdtemp(join(tmpdir(),"crew-reach-"));
  try{
    const env:NodeJS.ProcessEnv={HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,
      TEMP:dir,TMP:dir,PYTHONUTF8:"1",PYTHONNOUSERSITE:"1",AGENT_REACH_NO_CLOUD_HINT:"1"};
    for(const k of ["PATH","SYSTEMROOT","LANG"])if(process.env[k])env[k]=process.env[k];
    return await new Promise<unknown>((resolve,reject)=>{
      execFile(exe,req.args,{cwd:dir,env,signal,timeout:26000,maxBuffer:2*1024*1024,windowsHide:true},(err,stdout)=>{
        try{
          const data=JSON.parse(stdout);
          if(err&&data?.ok!==false)throw Error();
          resolve(data);
        }catch{reject(Error("Agent-Reach 未完成，可能已超时、取消或返回超限"))}
      });
    });
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});}
}

function canonical(raw:unknown,mode:ResearchMode){
  if(typeof raw!=="string"||raw.length>1000)return "";
  let u:URL;
  try{u=new URL(raw)}catch{return ""}
  if(u.protocol!=="https:"||u.username||u.password||u.port||!u.hostname.includes(".")||
    /(?:\.local|\.internal|\.localhost|\.lan|\.home|\.\d+)\.?$/i.test(u.hostname))return "";
  if(mode==="papers"){
    if(u.hostname!=="pubmed.ncbi.nlm.nih.gov"||!/^\/\d+\/?$/.test(u.pathname))return "";
    return u.origin+"/"+u.pathname.split("/")[1]+"/";
  }
  if((mode==="repo"||mode==="github")&&(u.hostname!=="github.com"||!/^\/[\w.-]+\/[\w.-]+\/?$/.test(u.pathname)))return "";
  u.hash="";
  for(const key of [...u.searchParams.keys()]){
    if(/^utm_|^(fbclid|gclid)$/i.test(key))u.searchParams.delete(key);
    else if(/key|secret|token|session|auth|sig/i.test(key))return "";
  }
  return u.href.length<=240?u.href:"";
}

export function normalizeReach(req:Request,value:unknown,at:number){
  const data=value as {ok?:boolean;backend?:string;items?:Record<string,unknown>[];error?:{code?:string}};
  if(data?.ok!==true){
    const code=data?.error?.code;
    const known=["NEED_SETUP","NEED_LOGIN","RATE_LIMITED","PLATFORM_BLOCKED","TIMEOUT","UPSTREAM_BROKEN","NOT_FOUND","BUSY","BAD_INPUT"];
    throw Error("公开检索未完成："+(code&&known.includes(code)?code:"无有效响应"));
  }
  if(data.backend!==req.backend||!Array.isArray(data.items))throw Error("来源渠道或响应格式不符");
  const items:Citation[]=[];
  const seen=new Set<string>();
  for(const row of data.items){
    const url=canonical(row?.url,req.mode);
    if(!url||seen.has(url)||items.length>=4)continue;
    const title=tidy(row.title,240), text=tidy(row.text,6001);
    if((!title&&!text)||/captcha|checking your browser|verify (?:that )?you are human|just a moment\.\.\.|安全验证/i.test(title+" "+text.slice(0,280)))continue;
    seen.add(url);
    const date=tidy(row.published_at,10);
    items.push({id:digest(url+"\n"+text+"\n"+at).slice(0,12),url,title:title||url,
      author:tidy(row.author,70),date:/^\d{4}-\d{2}-\d{2}$/.test(date)?date:"",
      excerpt:text.slice(0,6000),clipped:text.length>6000,mode:req.mode,fetched:at});
  }
  if(!items.length)throw Error("未取得可核对的公开资料，未写入缓存");
  return {items,omitted:data.items.length-items.length};
}

export class TeamResearch {
  private pending=new Map<string,{group:string;topic:string;abort:AbortController;job:Promise<Entry>}>();
  private closed=false;
  private retryAt=new Map<string,number>();
  constructor(private store:Pick<Store,"getSetting"|"setSetting">,private invoke=runReach,private now=Date.now,private papers=literature){}
  private key(group:string){return "reach.v1:"+group}
  private entries(group:string){
    const all=this.store.getSetting<Entry[]>(this.key(group))??[];
    const current=all.filter(e=>this.now()>=e.at&&this.now()-e.at<ttl);
    if(current.length!==all.length)this.store.setSetting(this.key(group),current);
    return current;
  }
  private save(group:string,entry:Entry){
    const all=this.entries(group).filter(e=>e.key!==entry.key);
    this.store.setSetting(this.key(group),[entry,...all].slice(0,24));
  }
  clear(group:string,topic?:string){
    for(const p of this.pending.values())if(p.group===group&&(!topic||p.topic===topic))p.abort.abort();
    this.store.setSetting(this.key(group),topic?this.entries(group).filter(e=>e.topic!==topic):[]);
  }
  close(){this.closed=true;for(const p of this.pending.values())p.abort.abort();this.pending.clear()}
  async read(group:string,topic:string,input:string,allowed:Allowed,confirm:(detail:string)=>Promise<boolean>,refresh=false):Promise<ResearchResult>{
    const check=async(signal?:AbortSignal)=>{
      if(this.closed||signal?.aborted||!await allowed()||this.closed||signal?.aborted)throw Error("话题或调研授权已变化");
    };
    await check();
    if(typeof input!=="string"||input.length>520)throw Error("无效检索");
    const list=this.entries(group).filter(e=>e.topic===topic);
    if(input==="list"){
      const unique=new Map<string,Citation>();
      for(const e of list)for(const c of e.items)if(!unique.has(c.url))unique.set(c.url,c);
      return {index:true,items:[...unique.values()].slice(0,12),cached:true,omitted:Math.max(0,unique.size-12)};
    }
    const ref=/^#([a-f0-9]{12})(?::([1-9]\d?))?$/.exec(input);
    if(ref){
      const c=list.flatMap(e=>e.items).find(c=>c.id===ref[1]);
      if(!c)throw Error("本话题没有该资料或已过期");
      const page=Number(ref[2]??1),pages=Math.max(1,Math.ceil(c.excerpt.length/1200));
      if(page>pages)throw Error("超出摘录范围");
      return {items:[{...c,excerpt:c.excerpt.slice((page-1)*1200,page*1200)}],page,pages,omitted:0,cached:true};
    }
    const req=researchRequest(input);
    const key=digest(JSON.stringify([group,topic,req.mode,req.term]));
    const old=list.find(e=>e.key===key);
    if(!refresh&&old)return {items:old.items,cached:true,omitted:old.omitted};
    const existing=this.pending.get(key);
    if(!existing){
      const delay=(this.retryAt.get(req.backend)??0)-this.now();
      if(delay>0)throw Error("渠道限流，请等待 "+Math.ceil(delay/1000)+" 秒。可查本话题已缓存的资料。");
      if(this.pending.size>=3)throw Error("调研请求较多，请稍后再试");
      const abort=new AbortController();
      const job=(async()=>{
        if(!await confirm(`${req.backend==="exa"?"Exa":req.backend==="github-api"?"GitHub API":req.backend} · ${req.mode}\n${req.mode==="verify"?reference(req.term).id:req.term}`))throw Error("已取消外发");
        await check(abort.signal);
        if(!req.args.length){
          const result=await this.papers(req.mode,req.term,this.now(),abort.signal);
          await check(abort.signal);
          const entry={topic,key,at:this.now(),...result};
          this.save(group,entry);
          return entry;
        }
        const raw=await this.invoke(req,abort.signal);
        await check(abort.signal);
        const at=this.now();
        const res=raw as {error?:{code?:string;retry_after_seconds?:number};meta?:{retry_after_seconds?:number}};
        if(res?.error?.code==="RATE_LIMITED"){
          const seconds=Number(res.error.retry_after_seconds??res.meta?.retry_after_seconds);
          this.retryAt.set(req.backend,at+(Number.isFinite(seconds)&&seconds>0?seconds:60)*1000);
        }
        const entry={topic,key,at,...normalizeReach(req,raw,at)};
        this.save(group,entry);
        return entry;
      })().finally(()=>this.pending.delete(key));
      this.pending.set(key,{group,topic,abort,job});
    }
    const current=this.pending.get(key)!;
    const entry=await current.job;
    await check(current.abort.signal);
    return {items:entry.items,cached:!!existing,omitted:entry.omitted};
  }
}

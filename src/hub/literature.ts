import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import type {Citation, ResearchMode} from "../shared/research.js";

const ncbi="https://eutils.ncbi.nlm.nih.gov/entrez/eutils/";
const europe="https://www.ebi.ac.uk/europepmc/webservices/rest/search";
const pmid=/^[1-9]\d{0,8}$/;
const doi=/^10\.\d{4,9}\/[-._;()/:a-z0-9+]+$/i;
const clean=(x:unknown)=>typeof x==="string"?x.replace(/<[^>]*>/g,"").replace(/[\p{C}\s]+/gu," ").trim():"";
const norm=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/g," ").replace(/\.$/,"").trim();
const invalid=()=>Error("文献接口响应不完整，请稍后重试");
type Row=Record<string,any>;
export function reference(term:string){
  const [raw,title,...extra]=term.split("|").map(x=>x.trim());
  const id=raw?.replace(/^(?:pmid|doi):\s*/i,"").toLowerCase()??"";
  if(extra.length||(!pmid.test(id)&&!doi.test(id))||title==="")throw Error("请输入 PMID 或 DOI，可在 | 后附题名");
  return {id,title};
}

// Serialize starts across topics. No cookies, credentials, redirects or query-bearing error logs.
const next=new Map<string,number>();
const blocked=new Map<string,number>();
async function get(endpoint:string,params:Record<string,string>,signal:AbortSignal){
  const pub=endpoint!==europe, name=pub?"PubMed":"Europe PMC";
  const now=Date.now(), start=Math.max(next.get(name)??0,now);
  next.set(name,start+400);
  await delay(start-now,undefined,{signal});
  if((blocked.get(name)??0)>Date.now())throw Error(name+" 限流中，请稍后再试");
  const url=new URL(endpoint);
  url.search=new URLSearchParams(pub?{db:"pubmed",retmode:"json",tool:"crewdesk",...params}:params).toString();
  const r=await fetch(url,{signal,redirect:"error",credentials:"omit"});
  if(!r.ok||!r.body){
    await r.body?.cancel();
    if(r.status===429){
      const retry=r.headers.get("retry-after");
      const ms=Number(retry)*1000||Date.parse(retry??"")-Date.now()||60000;
      blocked.set(name,Date.now()+Math.max(60000,ms));
    }
    throw Error(name+" 请求失败 HTTP "+r.status);
  }
  const reader=r.body.getReader(), chunks:Buffer[]=[];
  let size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if((size+=value.byteLength)>2_000_000){await reader.cancel();throw invalid()}
    chunks.push(Buffer.from(value));
  }
  const data=JSON.parse(Buffer.concat(chunks).toString()) as Row;
  if(!data||data.error)throw invalid();
  return data;
}

function record(row:Row,pub:boolean,at:number):Citation{
  const id=clean(pub?row.uid:row.pmid), title=clean(row.title);
  const src=clean(row.source), eid=clean(row.id);
  if((!pub&&(!/^[A-Z]{2,8}$/.test(src)||!/^[-\w.]+$/.test(eid)))||!title||(id&&!pmid.test(id))||(!id&&pub))throw invalid();
  const getId=(kind:string)=>clean(row.articleids?.find((x:Row)=>x.idtype===kind)?.value);
  const d=(pub?getId("doi"):clean(row.doi)).toLowerCase();
  const pmc=pub?getId("pmc"):clean(row.pmcid);
  const author=clean(pub?row.authors?.[0]?.name:row.authorList?.author?.[0]?.fullName||row.authorString?.split(",")[0]);
  const journal=clean(pub?row.source:row.journalInfo?.journal?.medlineAbbreviation||row.journalInfo?.journal?.title);
  const date=clean(pub?row.pubdate:row.pubYear).match(/\b\d{4}\b/)?.[0]??"";
  const types:string[]=(pub?row.pubtype:row.pubTypeList?.pubType)??[];
  const links:Row[]=(pub?row.references:row.commentCorrectionList?.commentCorrection)??[];
  const notices=[...types.map(clean),...links.map(x=>clean(x.reftype||x.type)+" "+clean(String(x.pmid||x.id||"")))]
    .filter(x=>/retract|errat|correct|expression of concern|withdraw|preprint/i.test(x));
  const abstract=pub?"":clean(row.abstractText);
  const url=pub?"https://pubmed.ncbi.nlm.nih.gov/"+id+"/":"https://europepmc.org/article/"+src+"/"+eid;
  return {id:createHash("sha256").update(url+at).digest("hex").slice(0,12),title:title.slice(0,1000),author,journal,date,url,
    pmid:id,doi:doi.test(d)?d:"",pmcid:/^PMC\d+$/.test(pmc)?pmc:"",notice:[...new Set(notices)].join(", "),
    mode:pub?"pubmed":"epmc",excerpt:abstract.slice(0,6000),clipped:abstract.length>6000,fetched:at};
}

export async function literature(mode:ResearchMode,term:string,at:number,abort:AbortSignal,read=get){
  const signal=AbortSignal.any([abort,AbortSignal.timeout(25000)]);
  const ref=mode==="verify"?reference(term):undefined;
  async function pubmed(){
    const query=ref?(pmid.test(ref.id)?ref.id+"[uid]":'"'+ref.id+'"[doi]'):term;
    const s=(await read(ncbi+"esearch.fcgi",{term:query,retmax:"4",sort:"relevance"},signal)).esearchresult;
    if(!s||s.errorlist||s.ERROR)throw Error("PubMed 未识别检索式或未找到记录");
    const ids:string[]=s.idlist;
    if(!Array.isArray(ids)||!ids.every(i=>pmid.test(i))||ids.length>4||!Number.isSafeInteger(+s.count)||+s.count<ids.length)throw invalid();
    if(!ids.length)return {items:[],omitted:0};
    const rows=(await read(ncbi+"esummary.fcgi",{id:ids.join(",")},signal)).result;
    const items=ids.map(i=>{
      if(rows?.[i]?.uid!==i)throw invalid();
      return record(rows[i],true,at);
    });
    return {items,omitted:+s.count-items.length};
  }
  async function epmc(){
    const query=ref?(pmid.test(ref.id)?"EXT_ID:"+ref.id+" AND SRC:MED":'DOI:"'+ref.id+'"'):term;
    const data=await read(europe,{query,format:"json",resultType:"core",pageSize:"4"},signal);
    const rows:Row[]=data.resultList?.result;
    if(!Array.isArray(rows)||rows.length>4||!Number.isSafeInteger(data.hitCount)||data.hitCount<rows.length)throw invalid();
    return {items:rows.map(x=>record(x,false,at)),omitted:data.hitCount-rows.length};
  }
  try{
    if(!ref){
      const result=await (mode==="pubmed"?pubmed():epmc());
      if(!result.items.length)throw Error("未找到文献，请调整检索式");
      return result;
    }
    const [a,b]=await Promise.all([pubmed(),epmc()]);
    const p=a.items[0],e=b.items[0];
    if(!p||!e||a.items.length!==1||b.items.length!==1||a.omitted||b.omitted)
      throw Error("无法唯一核验，PubMed 或 Europe PMC 缺少记录或有多条匹配");
    const issues:string[]=[];
    if([p,e].some(c=>(pmid.test(ref.id)?c.pmid:c.doi)!==ref!.id))issues.push("输入编号不符");
    for(const field of ["pmid","doi","title","date"] as const){
      if(!p[field]||!e[field])issues.push(field+" 缺失");
      else if(norm(p[field])!==norm(e[field]))issues.push(field+" 不一致");
    }
    if(p.title.length>=1000||e.title.length>=1000)issues.push("题名过长");
    if(ref.title&&[p,e].some(c=>norm(c.title)!==norm(ref.title!)))issues.push("输入题名不符");
    const notice=[...new Set([p.notice,e.notice].filter(Boolean))].join(" / ");
    const check=issues.length?"待复核 · "+issues.join("、"):"两库 PMID、DOI、题名、年份一致"+(ref.title?"，输入题名匹配":"");
    const item:Citation={...p,mode:"verify",check,notice,secondary:e.url,excerpt:e.excerpt,clipped:e.clipped,
      id:createHash("sha256").update(term+at).digest("hex").slice(0,12)};
    if(issues.length)return {items:[{...p,check},{...e,check}],omitted:0};
    return {items:[item],omitted:0};
  }catch(err){
    if(signal.aborted)throw Error("文献检索超时或已取消");
    if(err instanceof Error&&/^(PubMed|Europe PMC|文献接口|未找到文献|无法唯一核验)/.test(err.message))throw err;
    throw Error("文献接口不可用或响应异常，未完成检索或核验");
  }
}

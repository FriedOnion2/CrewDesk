import test from "node:test";
import assert from "node:assert/strict";
import {literature,reference} from "../src/hub/literature.js";
import {researchRequest,TeamResearch} from "../src/hub/research.js";
import {researchText} from "../src/shared/research.js";

function fixture(){
  const calls:string[]=[];
  const p={uid:"1234",title:"Public data.",pubdate:"2021 Mar",articleids:[{idtype:"doi",value:"10.1234/AB"}],references:[{reftype:"Erratum in",pmid:1235}]};
  const e={source:"MED",id:"1234",pmid:"1234",doi:"10.1234/ab",title:"Public data",pubYear:"2021",abstractText:"excerpt"+"x".repeat(7000),pubTypeList:{pubType:["Retracted Publication"]}};
  const result=[e];
  const read=async(url:string,params:Record<string,string>)=>{
    calls.push(JSON.stringify(params));
    if(url.includes("esearch"))return {esearchresult:{idlist:["1234"],count:"1"}};
    if(url.includes("esummary"))return {result:{"1234":p}};
    return {hitCount:result.length,resultList:{result}};
  };
  const values=new Map<string,unknown>();
  const h=new TeamResearch({getSetting:<T>(k:string)=>values.get(k) as T,setSetting:(k,v)=>{values.set(k,v)}},undefined,Date.now,
    (mode,term,at,abort)=>literature(mode,term,at,abort,read));
  const run=(term:string)=>h.read("g","t","verify:"+term,async()=>true,async detail=>{assert.doesNotMatch(detail,/Public data/);return true});
  return {calls,h,e,p,result,run};
}

test("Reference parsing rejects injected operators, malformed identifiers and secrets",()=>{
  for(const raw of ["0","123 OR all","10.0000/x\"","10.4/test","1234|","1234|a|b"])assert.throws(()=>reference(raw));
  assert.equal(reference("DOI: 10.1234/ABC").id,"10.1234/abc");
  assert.throws(()=>researchRequest("epmc:api_key=x"));
  assert.equal(researchRequest("pubmed:FAIR[Title] AND 2016[dp]").backend,"PubMed");
});

test("Both registries agree, warnings retained, title stays local and abstract is paged",async()=>{
  const {h,run,calls}=fixture();
  const r=await run("1234 | Public data");
  assert.equal(r.items.length,1);
  const text=researchText(r);
  assert.match(text,/输入题名匹配/);
  assert.match(text,/Erratum in 1235/);
  assert.match(text,/Retracted Publication/);
  assert.doesNotMatch(text,/excerpt/);
  assert.doesNotMatch(calls.join(""),/Public data/);
  assert.equal((await run("1234 | Public data")).cached,true);
  assert.equal(calls.length,3);
  const page=await h.read("g","t","#"+r.items[0]!.id+":2",async()=>true,async()=>false);
  assert.equal(page.pages,5);
  assert.equal(page.items[0]?.excerpt.length,1200);
  assert.equal(page.items[0]?.clipped,true);
});

test("Wrong input ID, supplied title, missing DOI or conflicting year cannot pass",async()=>{
  const {run,e}=fixture();
  assert.match(researchText(await run("1234 | Wrong")),/输入题名不符/);
  assert.match(researchText(await run("1235")),/输入编号不符/);
  e.doi="";
  assert.match(researchText(await run("1234")),/doi 缺失/);
  e.doi="10.1234/ab";e.pubYear="2022";
  assert.match(researchText(await run("10.1234/ab")),/date 不一致/);
});

test("Ambiguous or absent records never count as verification",async()=>{
  const {run,result,e}=fixture();
  result.push(e);
  await assert.rejects(run("1234"),/无法唯一核验/);
  result.length=0;
  await assert.rejects(run("1234"),/无法唯一核验/);
  result.push(e);
  assert.equal((await run("1234")).cached,false);
});

test("Approval denial and revoked access prevent delivery and cache writes",async()=>{
  const {h,calls}=fixture();
  await assert.rejects(h.read("g","t","pubmed:test",async()=>true,async()=>false),/取消/);
  assert.equal(calls.length,0);
  let count=0;
  await assert.rejects(h.read("g","t","epmc:test",async()=>++count<3,async()=>true),/授权/);
  assert.equal((await h.read("g","t","list",async()=>true,async()=>false)).items.length,0);
});

test("Rate limits are reported without automatic retries",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response("",{status:429})});
  const query=()=>literature("pubmed","test",1,new AbortController().signal);
  await assert.rejects(query(),/429/);
  await assert.rejects(query(),/限流/);
  assert.equal(calls,1);
});

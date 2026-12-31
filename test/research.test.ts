import test from "node:test";
import assert from "node:assert/strict";
import {TeamResearch,normalizeReach,researchRequest} from "../src/hub/research.js";
import {researchText} from "../src/shared/research.js";
import {skillHint} from "../src/shared/skills.js";
import {Store} from "../src/hub/store.js";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const paper={url:"https://pubmed.ncbi.nlm.nih.gov/26978244/?utm_source=x",title:"FAIR Guiding Principles",text:"Evidence ".repeat(900),published_at:"2016-03-15T00:00:00Z"};
const reply={ok:true,backend:"exa",items:[paper,paper,{url:"https://example.com",title:"irrelevant"}]};
const yes=async()=>true;
const no=async()=>false;
const query="papers:FAIR principles";
const memory=()=>{
  const values=new Map<string,unknown>();
  return {getSetting:<T>(key:string)=>values.get(key) as T|undefined,setSetting:(key:string,value:unknown)=>{values.set(key,value)}};
};

test("Research queries are constrained to public search and repository reads",()=>{
  for(const bad of ["repo:a/b/secret","repo:--arg","repo:foo/..","web:--help","web:/home/test","web:user@example.org","web:GH_TOKEN=ghp_example","web:x\nabc","papers:C:\\lab","read:http://example.org","web:api_key=x","web:in\u202eput"])
    assert.throws(()=>researchRequest(bad));
  assert.equal(researchRequest(query).args[2],"site:pubmed.ncbi.nlm.nih.gov FAIR principles");
  assert.equal(researchRequest("repo:quarto-dev/quarto-cli").backend,"github-api");
  const r={name:"agent-reach",id:"a",hash:"h",version:"",roles:["researcher"],members:[],exclude:[]};
  assert.equal(skillHint([r],{id:"b",roleIds:[]}),"");
  assert.match(skillHint([r],{id:"a",roleIds:["researcher"]}),/research=/);
});

test("Research drops duplicates, foreign sources, CAPTCHA, private URLs and raw fields",()=>{
  const item=normalizeReach(researchRequest(query),reply,1);
  assert.equal(item.items.length,1);
  assert.equal(item.omitted,2);
  assert.equal(item.items[0]!.url,"https://pubmed.ncbi.nlm.nih.gov/26978244/");
  assert.equal(item.items[0]!.clipped,true);
  for(const bad of [{...reply,backend:"gh"},{...reply,items:[{...paper,title:"Checking your browser - reCAPTCHA"}]},
    {...reply,items:[{url:"http://host.local/test"},{url:"https://127.0.0.1/"},{url:"https://site.test/?token=xyz"}]}])
    assert.throws(()=>normalizeReach(researchRequest("web:fair"),bad,1));
});

test("Research single-flight, scoped reuse, bounded paging, expiry and manual refresh",async()=>{
  let now=1000,calls=0,approved=0;
  const g=new TeamResearch(memory(),async()=>{calls++;return reply},()=>now);
  const ask=()=>g.read("a","t",query,yes,async()=>{approved++;return true});
  const [one,two]=await Promise.all([ask(),ask()]);
  assert.equal(calls,1);assert.equal(approved,1);
  assert.equal(two.cached,true);
  const id="#"+one.items[0]!.id;
  assert.ok(researchText(one).length<500);
  assert.equal((await g.read("a","t",id+":2",yes,no)).items[0]!.excerpt.length,1200);
  await assert.rejects(g.read("a","t",id+":6",yes,no));
  await assert.rejects(g.read("a","other",id,yes,yes));
  await assert.rejects(g.read("b","t",id,yes,yes));
  await assert.rejects(g.read("a","t",query,no,yes));
  await assert.rejects(g.read("a","t",query,yes,no,true));
  assert.ok((await ask()).cached);
  now+=12*3600000;
  await assert.rejects(g.read("a","t",id,yes,no));
  assert.equal((await ask()).cached,false);
  assert.equal(calls,2);
  await g.read("a","t",query,yes,yes,true);
  assert.equal(calls,3);
  g.clear("a","t");
  assert.equal((await g.read("a","t","list",yes,no)).items.length,0);
});

test("Research cancellation, revocation and rate limits cannot publish late results",async()=>{
  let allowed=true;
  const g=new TeamResearch(memory(),async()=>{allowed=false;return reply});
  await assert.rejects(g.read("a","t",query,async()=>allowed,yes));
  assert.equal((await g.read("a","t","list",yes,no)).items.length,0);
  const clear=new TeamResearch(memory(),async()=>{clear.clear("a","t");return reply});
  await assert.rejects(clear.read("a","t",query,yes,yes));
  let calls=0;
  const limited=new TeamResearch(memory(),async()=>{calls++;return {ok:false,error:{code:"RATE_LIMITED"}}});
  await assert.rejects(limited.read("a","t",query,yes,yes),/RATE_LIMITED/);
  await assert.rejects(limited.read("a","t",query,yes,yes),/限流/);
  assert.equal(calls,1);
});

test("Research survives SQLite restart without retaining search terms",async t=>{
  const root=mkdtempSync(join(tmpdir(),"crew-research-"));
  let db=new Store(join(root,"hub.db"));
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})});
  const g=new TeamResearch(db,async()=>reply);
  await g.read("a","t",query,yes,yes);
  assert.doesNotMatch(JSON.stringify(db.getSetting("reach.v1:a")),/FAIR principles/);
  g.close(); db.close();
  db=new Store(join(root,"hub.db"));
  const h=new TeamResearch(db,async()=>{throw Error("no network")});
  assert.ok((await h.read("a","t",query,yes,no)).cached);
  assert.ok(researchText(await h.read("a","t","list",yes,no)).length<180);
  h.clear("a");
  assert.deepEqual(db.getSetting("reach.v1:a"),[]);
});

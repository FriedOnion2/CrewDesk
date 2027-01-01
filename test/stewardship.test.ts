import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {dayWindow,overlap} from "../src/hub/stewardship.js";
import {Hub} from "../src/hub/hub.js";
import {FakeAdapter,waitFor} from "./fake-adapter.js";
import type {Task} from "../src/shared/types.js";

test("预算日界尊重夏令时和群时区",()=>{
  for(const [date,hours] of [["2026-03-08",23],["2026-11-01",25]] as const){
    const w=dayWindow(Date.parse(date+"T12:00Z"),"America/New_York");
    assert.equal(w.end-w.start,hours*3600000);
  }
  assert.equal(dayWindow(Date.parse("2026-12-31T16:00Z"),"Asia/Shanghai").day,20270101);
});
test("分工识别排除其他话题、验收、取消和同一负责人",()=>{
  const a={id:"a",ownerId:"A",topicId:"t",title:"图  12",acceptance:"x",scopeGlobs:[]} as unknown as Task;
  const b={...a,id:"b",ownerId:"B",title:"图 12"};
  assert.equal(overlap(a,[b]),b);
  for(const patch of [{topicId:"x"},{ownerId:"A"},{reviewerId:"A"},{cancelled:true},{status:"done" as const},{acceptance:"y"},{scopeGlobs:["other/**"]}])
    assert.equal(overlap(a,[{...b,...patch}]),undefined);
});
test("跨成员复用、版本变更、预算提醒去重和回访恢复",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"crew-budget-"));
  process.env.AIWG_WORKSPACES=join(dir,"work");
  const a=new FakeAdapter(),opts={dbPath:join(dir,"db"),modelsFile:join(dir,"models.json"),watchModels:false,adapters:[a]};
  let h=new Hub(opts);
  try{
    await h.start();
    const g=await h.createGroup({name:"test",rootDir:join(dir,"project"),goal:"test",dispatchMode:"manual",useGit:false,hostIndex:0,
      members:["A","B"].map(name=>({name,roleIds:["host"],providerId:"fake",model:"fake-1",roleExtra:"",permissionTier:"readonly",effort:"low",inheritPersonalSetup:false}))});
    const snap=await h.getSnapshot(g.id),topic=snap.topics[0]!.id,id=snap.members[0]!.id;
    await assert.rejects(h.updateGroup(g.id,{dailyTokens:-1}));
    await h.updateGroup(g.id,{dailyTokens:130,deferCheckins:true});
    const file=join(g.rootDir,"x.tsv"),q="核对火山图 x.tsv |log2FC|>1 padj<0.05";
    writeFileSync(file,"logFC\tFDR\n1\t0.01");
    for(const [i,name] of ["A","B"].entries()){
      a.scripts.set(name,async c=>{await c.tool("read_context",{table:q});c.say("ok")});
      await h.sendMessage(g.id,topic,"@"+name+" 核对");
      await waitFor(()=>h.store.listTurnLogs(g.id).length>i,10000,"done");
    }
    h.checkBudget(g.id);
    assert.equal(h.store.listEvents(g.id,{topicId:topic,kinds:["system"]}).filter(e=>JSON.stringify(e.payload).includes("今日 Token")).length,2);
    const r=await h.usageReport(g.id);
    assert.equal(r.today?.used,220);assert.equal(r.history?.[0]?.repeat,id);
    assert.equal(h.tables.reads,1);
    writeFileSync(file,"logFC\tFDR\n2\t0.02");
    await h.sendMessage(g.id,topic,q);
    const changed=(await h.usageReport(g.id)).history![0]!;
    assert.equal(changed.previous,r.history![0]!.hash);
    assert.equal(changed.repeat,undefined);
    h.store.setSetting("scheduledWakes",{[id]:{memberId:id,topicId:topic,note:"test",at:Date.now(),setAt:Date.now()}});
    h["fireScheduledWake"](id);
    assert.equal(h["loadScheduledWakes"]()[id]!.at,r.today!.end);
    await h.close();h=new Hub(opts);await h.start();
    assert.equal((await h.usageReport(g.id)).history![0]!.hash,changed.hash);
    assert.equal(h["loadScheduledWakes"]()[id]!.deferred,true);
    await h.updateGroup(g.id,{dailyTokens:0});
    assert.equal(h["loadScheduledWakes"]()[id]!.deferred,false);
  }finally{await h.close();rmSync(dir,{recursive:true,force:true})}
});

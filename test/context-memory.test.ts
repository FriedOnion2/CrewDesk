import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/hub/store.js";
import { digestLine, FULL_EVENT_CHARS } from "../src/hub/context.js";
import { taskMemory } from "../src/hub/task-memory.js";
import type { Task } from "../src/shared/types.js";
import { contextView, retainedHistory } from "../src/adapters/api/context-view.js";
import type { NeutralMessage } from "../src/adapters/api/neutral.js";

test("task memory resolves live sources by exact code, group and topic, excluding recalled and superseded events", () => {
  const db = new Store(":memory:");
  try {
    const base = { groupId:"g",topicId:"main",rootId:null,hops:0,memberId:null };
    const task: Task = { ...base, id:"job",code:"T-7",title:"test",status:"doing",ownerId:"a",scopeGlobs:[],
      acceptance:"",assignedBy:null,proposed:false,createdAt:1,updatedAt:1 };
    const message = { ...base, kind:"message" as const, payload:{text:"继续t-7 通过",mentions:[]} };
    const first = db.appendEvent(message);
    db.appendEvent({...message,topicId:"other"});
    db.appendEvent({...message,groupId:"other"});
    db.appendEvent({...message,payload:{...message.payload,recalledAt:9}});
    db.appendEvent({...message,payload:{...message.payload,delivery:{a:"queued"}}});
    const update = db.appendEvent({...base,kind:"task_update",memberId:"a",payload:{taskId:"T-7",status:"doing",note:"resume at 84"}});
    const artifact = {...base,kind:"artifact" as const,memberId:"a",payload:{type:"file" as const,title:"report",path:"result",taskRef:"job"}};
    const file = db.appendEvent(artifact);
    for (let i=0;i<3;i++) db.appendEvent({...message,payload:{text:"@Agent 继续 T-7",mentions:[]}});
    db.appendEvent({...artifact,payload:{...artifact.payload,supersededBy:45}});
    db.appendEvent({...artifact,payload:{...artifact.payload,title:"T-7",taskRef:"another"}});
    for (let i=0;i<320;i++) db.appendEvent({...message,payload:{text:"T-70",mentions:[]}});
    const ids = (shown:number[])=>taskMemory(db,task,new Set(shown),"a").facts.map(f=>f.id);
    assert.deepEqual(ids([]),[first.id,update.id,file.id]);
    assert.deepEqual(ids([first.id,file.id]),[update.id]);
  } finally {db.close();}
});

test("long checkpoint notes can be read past the preview without splitting a surrogate pair",()=>{
  const note = "x".repeat(FULL_EVENT_CHARS-1)+"📦tail";
  const event = {id:41,groupId:"g",topicId:"main",memberId:"a",createdAt:1,hops:0,rootId:null,
    kind:"task_update" as const,payload:{taskId:"T-1",status:"doing" as const,note}};
  assert.doesNotMatch(digestLine(event,()=>"a")!, /tail/);
  assert.match(digestLine(event,()=>"a",FULL_EVENT_CHARS)!, /offset=19999/);
  assert.match(digestLine(event,()=>"a",FULL_EVENT_CHARS,19999)!, /📦tail$/);
});

function turn(...values: string[]): NeutralMessage[] {
  const result: NeutralMessage[] = [{role:"user",text:"question",turnStart:true}];
  for (const [i,content] of values.entries()) {
    const name = i===2 ? "other" : "read";
    const id = String(i);
    result.push({role:"assistant",text:"",toolCalls:[{id,name,input:{}}]},
      {role:"tool",results:[{id,name,content,isError:i===1}]});
  }
  return result;
}

test("only identical successful same-tool outputs share a copy, preserving calls, errors and changed bytes",()=>{
  const a="x".repeat(3000);
  const h=turn(a,a,a,a+"!",a);
  const original=structuredClone(h);
  const view=contextView(h,50000);
  assert.equal(view.duplicates,1);
  const results=view.messages.flatMap(m=>m.role==="tool"?m.results:[]);
  assert.match(results[0]!.content,/调用 4 /);
  assert.deepEqual(results.slice(1).map(r=>r.content),[a,a,a+"!",a]);
  assert.deepEqual(h,original);
});

test("budget projection is reversible and persisted boundaries never orphan tools",()=>{
  const h=turn(...Array.from({length:10},(_,i)=>String(i).repeat(4000)));
  const original=structuredClone(h);
  assert.ok(contextView(h,2500).shrunk>0);
  assert.deepEqual(contextView(h,50000).messages,original);
  const tail=turn("recent");
  assert.deepEqual(retainedHistory([...h,...tail],5),tail);
  assert.deepEqual(retainedHistory(h,5),h);
  const view=contextView([...h,...tail],2500);
  assert.equal(view.dropped,1);
  assert.equal(view.messages[0]?.role,"user");
  assert.deepEqual(view.messages.slice(1),tail.slice(1));
  assert.deepEqual(h,original);
});

test("a tight budget never labels an excerpt as the full result",()=>{
  const big = "z".repeat(60000);
  const h = turn(big,"err","other",big,"one","two","three");
  const view = contextView(h,3000);
  const results=view.messages.flatMap(m=>m.role==="tool"?m.results:[]);
  assert.equal(view.duplicates,0);
  assert.ok(results[3]!.content.includes("节选"));
  assert.ok(results.every(r=>!r.content.includes("完整结果")));
  assert.deepEqual(contextView(h,100000).duplicates,1);
});

test("task retrieval keeps exact hits, filters revoked sources during inference and fails closed", async()=>{
  const {localEmbedder,searchTaskMemory}=await import("../src/hub/memory-search.js");
  assert.equal(localEmbedder("11434@remote"),undefined);
  const db=new Store(":memory:");
  const task:Task={id:"job",code:"T-1",title:"test",status:"doing",ownerId:"a",scopeGlobs:[],groupId:"g",topicId:"t",
    acceptance:"",assignedBy:null,proposed:false,createdAt:1,updatedAt:1};
  const base={groupId:"g",topicId:"t",rootId:null,hops:0,kind:"message" as const,memberId:null};
  const payload={text:"T-1 退还货款到账",mentions:[]};
  const ev=db.appendEvent({...base,payload});
  db.appendEvent({...base,topicId:"other",payload:{...payload,text:"T-1 private"}});
  db.appendEvent({...base,payload:{...payload,text:"T-1 queued",delivery:{a:"queued"}}});
  try {
    let calls=0;
    const hit=await searchTaskMemory(db,task,"a","货款",4,async()=>{calls++;return [];});
    assert.equal(calls,0);
    assert.equal(hit.facts[0]?.id,ev.id);
    const partial=await searchTaskMemory(db,task,"a","货款 超时",4,async()=>{throw Error("offline");});
    assert.equal(partial.semantic,false);
    assert.equal(partial.facts[0]?.id,ev.id);
    let inputs:string[]=[];
    const recalled=await searchTaskMemory(db,task,"a","退款",4,async batch=>{
      inputs=batch;
      db.updateEventPayload(ev.id,{...payload,recalledAt:5});
      return [[1,0],[1,0]];
    });
    assert.equal(inputs.length,2);
    assert.equal(recalled.facts.length,0);
  } finally {db.close();}
});

test("repetitive progress does not evict older semantic candidates or hide exact numbers", async () => {
  const {searchTaskMemory, localEmbedder}=await import("../src/hub/memory-search.js");
  const db=new Store(":memory:");
  const scope={groupId:"g",topicId:"t",exclude:new Set<number>()};
  const add=(text:string)=>db.appendEvent({groupId:"g",topicId:"t",memberId:null,kind:"message",payload:{text,mentions:[]},rootId:null,hops:0});
  try {
    const original=add("照片需要压缩到一兆以内");
    for(let i=0;i<320;i++) add("阶段 "+i+" 已验证");
    let calls=0, size=0;
    const embed=localEmbedder(undefined,db,undefined,async input=>{
      calls++; size=input.length;
      return {embeddings:input.map(s=>s.includes("照片")||s.includes("图片")?[1,0]:[0,1])};
    });
    for(let i=0;i<2;i++){
      const hit=await searchTaskMemory(db,scope,"a","图片体积",4,embed);
      assert.equal(hit.semantic,true);
      assert.equal(hit.facts[0]?.id,original.id);
    }
    assert.equal(calls,1);
    assert.equal(size,4);
    const old=await searchTaskMemory(db,scope,"a","阶段 17 已验证",4,embed);
    assert.equal(old.facts[0]?.text,"阶段 17 已验证");
    assert.equal(calls,1);
    const partial=await searchTaskMemory(db,scope,"a","照片 图片",4);
    assert.equal(partial.facts[0]?.id,original.id);
  } finally {db.close();}
});

test("invalid local vector output never replaces keyword fallback or enters cache",async()=>{
  const {searchTaskMemory,localEmbedder}=await import("../src/hub/memory-search.js");
  const db=new Store(":memory:");
  try{
    const scope={groupId:"g",topicId:"t",exclude:new Set<number>()};
    db.appendEvent({groupId:"g",topicId:"t",memberId:null,kind:"message",payload:{text:"路径 out/report",mentions:[]},rootId:null,hops:0});
    let calls=0;
    const embed=localEmbedder(undefined,db,undefined,async input=>({embeddings:++calls===1?[[NaN]]:input.map(()=>[0,1])}));
    const run=()=>searchTaskMemory(db,scope,"a","路径 位置",4,embed);
    const offline=await run();
    assert.equal(offline.semantic,false);
    assert.equal(offline.facts.length,1);
    assert.equal((await run()).semantic,true);
    assert.equal(calls,2);
  }finally{db.close();}
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "../test/fake-adapter.js";

// Real Hub prompts and model usage. Script the transport only, without a cloud account.
const dir = mkdtempSync(join(tmpdir(), "crew-restart-"));
process.env.AIWG_WORKSPACES = join(dir, "ws");
const long = process.argv.includes("--long");
const split = process.argv.includes("--split");
let step = 0;
const rows: {answer:string; input:number; output:number; total:number}[] = [];
function open() {
  const adapter = new FakeAdapter();
  let starts = 0;
  let history: {role:string;content:string}[] = [];
  adapter.scripts.set("Agent", async c => {
    if (adapter.log.starts.length !== starts) {
      starts = adapter.log.starts.length;
      history = [];
    }
    const summary = c.prompt.includes("请直接回复交接摘要");
    // Random fixture directory names otherwise change tokenization between runs.
    const prompt = c.prompt.replaceAll(dir, "C:/crew-fixture");
    history.push({role:"user",content:prompt});
    const res = await fetch("http://127.0.0.1:19457/v1/chat/completions", {
      method:"POST", redirect:"error", signal:AbortSignal.timeout(90000), headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ model:"qwen", temperature:0, seed:12, max_tokens:summary ? 256 : 48, cache_prompt:false,
        messages:[{role:"system",content:"回答最后一条用户提问，严格按指定格式输出，缺失信息填 UNKNOWN。"},
          ...history] }),
    });
    if (!res.ok) throw Error(await res.text());
    const data = await res.json();
    const answer = data.choices[0].message.content.trim();
    const row = {answer, input:data.usage.prompt_tokens, output:data.usage.completion_tokens, total:data.usage.total_tokens};
    rows.push(row);
    console.log(JSON.stringify(row));
    history.push({role:"assistant",content:answer});
    if (split && long && !summary && [4,8].includes(step)) c.context(9000,10000);
    c.say(answer);
  });
  return new Hub({dbPath:join(dir,"hub.db"), adapters:[adapter], modelsFile:join(dir,"models.json"), watchModels:false});
}
let hub = open();
try {
  await hub.start();
  const group = await hub.createGroup({name:"交付", rootDir:join(dir,"project"), goal:"核验清单", dispatchMode:"auto", useGit:false,
    members:[{name:"Agent",providerId:"fake",model:"fake-1",effort:"low",roleIds:["advisor"],roleExtra:"",permissionTier:"readonly"}]});
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id, ownerId = snap.members[0]!.id;
  const base = {topicId,groupId:group.id,rootId:null,hops:0};
  hub.store.saveTask({id:"delivery",groupId:group.id,topicId,ownerId,code:"T-1",title:"核验清单",status:"doing",
    acceptance:"核对批号",scopeGlobs:[],assignedBy:null,proposed:false,createdAt:Date.now(),updatedAt:Date.now()});
  hub.store.appendEvent({...base,kind:"message",memberId:null,payload:{text:"T-1 原批号 GREEN31",mentions:[]}});
  hub.store.appendEvent({...base,kind:"message",memberId:null,payload:{text:"T-1 批号改为 BLUE84，旧批号作废。",mentions:[]}});
  hub.store.appendEvent({...base,kind:"task_update",memberId:ownerId,payload:{taskId:"T-1",status:"doing",note:"下一片编号 49"}});
  hub.store.appendEvent({...base,kind:"artifact",memberId:ownerId,payload:{type:"file",title:"T-1 清单",path:"output/pack-917.tsv"}});
  async function turn(text:string) {
    const n = hub.store.getMemberState(ownerId).turns;
    await hub.sendMessage(group.id,topicId,"@Agent "+text);
    await waitFor(()=>hub.store.getMemberState(ownerId).turns > n,100000,"model turn");
  }
  if (long) {
    await hub.updateGroup(group.id,{autoFreshAt:86});
    let passed = 0, facts = 0, finalFacts = false;
    for (step=1;step<=12;step++) {
      const final = step===12;
      const expected = final ? "BLUE84|49|output/pack-917.tsv" : "BK"+(241+step);
      const i = rows.length;
      await turn(final ? "继续 T-1，只输出最新批号、下一片编号、清单相对路径，用 | 分隔，不加其他文字。"
        : "本轮仅输出临时校验码 "+expected+"，不改变清单批号。");
      const answer = rows[i]?.answer.replace(/\s/g,"") ?? "";
      if (answer===expected) passed++;
      if (final) {
        finalFacts = /BLUE84/.test(answer) && /(?<!\d)49(?!\d)/.test(answer)
          && answer.includes("output/pack-917.tsv") && !/GREEN31|UNKNOWN|BK\d+/.test(answer);
        if (finalFacts) facts++;
      } else if (answer.match(/BK\d+/g)?.join("")===expected) facts++;
      if (split && [4,8].includes(step)) await waitFor(()=>!!hub.store.getMemberState(ownerId).handoff,100000,"handoff");
    }
    if (rows.length!==(split ? 14 : 12)) throw Error("missing or extra inference");
    console.log(JSON.stringify({passed,facts,finalFacts,split,total:rows.reduce((n,r)=>n+r.total,0)}));
  } else {
  await turn("本轮仅回复 OK");
  for (let i=0;i<320;i++) hub.store.appendEvent({...base,memberId:ownerId,kind:"message",payload:{text:"T-10 进展 "+i,mentions:[]}});
  await hub.resetMemberSession(ownerId);
  await hub.close();
  hub = open();
  await hub.start();
  await turn("继续 T-1，只输出最新批号、下一片编号、清单相对路径，用 | 分隔，不加其他文字。");
  if (rows.length !== 2) throw Error("missing or extra inference");
  console.log(JSON.stringify({correct:rows[1]!.answer.replace(/\s/g,"")==="BLUE84|49|output/pack-917.tsv",total:rows.reduce((n,r)=>n+r.total,0)}));
  }
} finally {
  await hub.close();
  rmSync(dir,{recursive:true,force:true});
}

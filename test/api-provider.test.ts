import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectFormats, testConnection } from "../src/adapters/api/detect.js";
import { redactSecrets } from "../src/adapters/api/errors.js";
import type { SecretBox } from "../src/hub/api-providers.js";
import { Hub } from "../src/hub/hub.js";
import { parseConnectionBlob, type ApiKind } from "../src/shared/api-providers.js";
import type { GroupEvent, MemberDraft, MessagePayload, PermissionTier } from "../src/shared/types.js";
import { waitFor } from "./fake-adapter.js";
import { FakeLlm, lastToolResults } from "./fake-llm.js";

const KEY = "sk-test-SECRET-abcdef123456";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 假的加密器：可逆，但密文里不出现明文 */
const box: SecretBox = {
  available: () => true,
  encrypt: (p) => Buffer.from([...Buffer.from(p, "utf8")].map((b) => b ^ 0x5a)).toString("base64"),
  decrypt: (c) => Buffer.from([...Buffer.from(c, "base64")].map((b) => b ^ 0x5a)).toString("utf8"),
};

async function setupHub(llm: FakeLlm, kind: ApiKind, tier: PermissionTier,
  research:Pick<import("../src/hub/hub.js").HubOptions,"confirmResearch"|"researchTransport">={}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-api-ws-");
  const dataDir = tmp("awg-api-db-");
  const hub = new Hub({
    ...research,
    dbPath: join(dataDir, "hub.db"),
    adapters: [],
    modelsFile: join(tmp("awg-api-models-"), "models.json"),
    watchModels: false,
    secrets: box,
    apiRetryBaseMs: 5,
  });
  await hub.start();
  const events: GroupEvent[] = [];
  const updates: string[] = [];
  hub.onUpdate((u) => {
    updates.push(JSON.stringify(u));
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
  });
  const view = await hub.saveApiProvider({ vendor: "假厂商", baseUrl: kind === "openai" ? `${llm.base}/v1` : llm.base, apiKey: KEY, kind, models: [{ id: "m-1" }] });
  const root = join(tmp("awg-api-proj-"), "proj");
  const draft: MemberDraft = { providerId: view.id, name: "Api", model: "m-1", effort: "medium", roleIds: ["advisor"], roleExtra: "", permissionTier: tier };
  const group = await hub.createGroup({ name: "API 群", rootDir: root, goal: "测 API 接入", dispatchMode: "auto", members: [draft], useGit: false });
  await hub.updateGroup(group.id, { requireFullSpec: true });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const memberId = snap.members[0]!.id;
  return { hub, events, updates, view, root, group, topicId, memberId, dataDir };
}

test("团队调研：同话题只联一次网，拒绝外发、撤权及跨话题读取均生效",{skip:process.env.AIWG_TEST_REACH!=="1"},async()=>{
  const llm=new FakeLlm({key:KEY,models:"none"});
  await llm.listen();
  const approvals:string[]=[];
  let calls=0;
  const {hub,group,memberId,view,topicId,events,dataDir}=await setupHub(llm,"openai","readonly",{
    confirmResearch:async details=>{approvals.push(details);return !details.includes("forbidden")},
    researchTransport:async req=>{
      calls++;
      assert.equal(req.backend,"github-api");
      return {ok:true,backend:"github-api",items:[{title:"Quarto",url:"https://github.com/quarto-dev/quarto-cli",text:"source-only-483"}]};
    },
  });
  const prior=process.env.CODEX_HOME;
  try{
    process.env.CODEX_HOME=dataDir;
    const folder=join(dataDir,"skills","agent-reach");
    mkdirSync(folder,{recursive:true});
    const skill=join(folder,"SKILL.md");
    writeFileSync(skill,"---\nname: agent-reach\ndescription: public\n---\nPRIVATE_BODY");
    const peer=await hub.addMember(group.id,{providerId:view.id,name:"Peer",model:"m-1",effort:"medium",roleIds:["advisor"],roleExtra:"",permissionTier:"readonly"});
    const info=(await hub.scanSkills()).find(i=>i.id==="Codex/agent-reach")!;
    const rule={...info,roles:["advisor"],members:[],exclude:[]};
    await hub.assignSkill(group.id,info.id,rule);
    const other=await hub.createTopic(group.id,"restricted",[memberId]);
    const ask=async(name:string,q:string,answer:string)=>{
      llm.script.push({tools:[{name:"read_context",args:{research:q}}]},{text:answer});
      await hub.sendMessage(group.id,topicId,"@"+name+" 查公开资料");
      await waitFor(()=>events.some(e=>e.kind==="message"&&(e.payload as MessagePayload).text===answer),8000,answer);
      return lastToolResults(llm.chats.at(-1)!.body).at(-1)!.content;
    };
    const input="repo:quarto-dev/quarto-cli";
    assert.match(await ask("Api",input,"来源一"),/source-only-483/);
    assert.doesNotMatch(JSON.stringify(llm.chats[0]!.body),/source-only-483|PRIVATE_BODY/);
    assert.match(await ask("Peer",input,"来源二"),/source-only-483/);
    assert.equal(approvals.length,1);
    assert.equal(calls,1);
    assert.ok(approvals[0]!.includes("quarto-dev/quarto-cli"));
    assert.equal((await hub.topicResearch(group.id,other.id,"list")).items.length,0);
    assert.doesNotMatch(await ask("Api","github:forbidden","拒绝外发"),/source-only-483/);
    assert.equal(approvals.length,2);
    await hub.assignSkill(group.id,info.id,{...rule,exclude:[peer.id]});
    assert.doesNotMatch(await ask("Peer",input,"已排除"),/source-only-483/);
    writeFileSync(skill,"changed");
    assert.doesNotMatch(await ask("Api",input,"版本变化"),/source-only-483/);
    assert.equal(calls,1);
    await hub.topicResearch(group.id,topicId,"clear");
    assert.equal((await hub.topicResearch(group.id,topicId,"list")).items.length,0);
  }finally{
    if(prior===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=prior;
    await hub.close();await llm.close();
  }
});

test("共享图谱：两名 API 成员复用同一索引，个人排除与版本变化阻止读取",{skip:process.env.AIWG_TEST_GRAPH!=="1"},async()=>{
  const llm=new FakeLlm({key:KEY,models:"none"});
  await llm.listen();
  const {hub,root,view,group,topicId,events,dataDir}=await setupHub(llm,"openai","readonly");
  const prior=process.env.CODEX_HOME;
  try{
    process.env.CODEX_HOME=dataDir;
    const folder=join(dataDir,"skills","graphify");
    mkdirSync(folder,{recursive:true});
    const skill=join(folder,"SKILL.md");
    writeFileSync(skill,"---\nname: graphify\ndescription: test\n---\nPRIVATE_BODY");
    writeFileSync(join(root,"report.R"),"validate_rows <- function(x) x\nbuild_summary <- function(x) validate_rows(x)\n");
    const b=await hub.addMember(group.id,{providerId:view.id,name:"Peer",model:"m-1",effort:"medium",roleIds:["advisor"],roleExtra:"",permissionTier:"readonly"});
    const info=(await hub.scanSkills()).find(i=>i.id==="Codex/graphify")!;
    const rule={...info,roles:["advisor"],members:[],exclude:[]};
    await hub.assignSkill(group.id,info.id,rule);
    await assert.rejects(hub.projectGraph(group.id,"query","build_summary"));
    const first=await hub.projectGraph(group.id,"enable");
    assert.ok(first?.nodes);
    async function ask(name:string,answer:string){
      llm.script.push({tools:[{name:"read_context",args:{graph:"validate_rows"}}]},{text:answer});
      await hub.sendMessage(group.id,topicId,"@"+name+" 查询函数关系");
      await waitFor(()=>events.some(e=>e.kind==="message"&&(e.payload as MessagePayload).text===answer),10000,answer);
      return lastToolResults(llm.chats.at(-1)!.body).at(-1)!.content;
    }
    assert.match(await ask("Api","甲完成"),/build_summary/);
    assert.doesNotMatch(JSON.stringify(llm.chats[0]?.body),/PRIVATE_BODY|build_summary/);
    assert.match(await ask("Peer","乙完成"),/build_summary/);
    const metric=await hub.projectGraph(group.id,"refresh");
    assert.equal(metric?.repeat,1);
    await hub.assignSkill(group.id,info.id,{...rule,exclude:[b.id]});
    assert.doesNotMatch(await ask("Peer","排除完成"),/build_summary/);
    writeFileSync(skill,"updated");
    assert.doesNotMatch(await ask("Api","变化完成"),/build_summary/);
    await hub.projectGraph(group.id,"disable");
    assert.equal((await hub.getSnapshot(group.id)).group.graphEnabled,false);
  }finally{
    if(prior===undefined) delete process.env.CODEX_HOME;else process.env.CODEX_HOME=prior;
    await hub.close();await llm.close();
  }
});

test("技能按需交付：唤醒不带正文，角色授权可读，个人排除立即阻止后续读取", async () => {
  const llm = new FakeLlm({key:KEY,models:"none"});
  await llm.listen();
  const {hub,group,memberId,topicId,events,dataDir}=await setupHub(llm,"openai","readonly");
  const prior=process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME=dataDir;
    const folder=join(dataDir,"skills","audit-notes");
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,"SKILL.md"),"---\nname: audit-notes\ndescription: Check citations\n---\nEvidence-only-783");
    const info=(await hub.scanSkills()).find(s=>s.id==="Codex/audit-notes")!;
    const rule={...info,roles:["advisor"],members:[],exclude:[]};
    const read={tools:[{name:"member_guide",args:{skill:info.name}}]};
    for (const answer of ["已查看","已拒绝"]) {
      await hub.assignSkill(group.id,info.id,{...rule,exclude:answer==="已查看"?[]:[memberId]});
      llm.script.push(read,{text:answer});
      await hub.sendMessage(group.id,topicId,"@Api 查阅技能");
      await waitFor(()=>events.some(e=>e.kind==="message" && (e.payload as MessagePayload).text===answer),5000,answer);
    }
    assert.match(JSON.stringify(llm.chats[0]!.body),/audit-notes/);
    assert.doesNotMatch(JSON.stringify(llm.chats[0]!.body),/Evidence-only-783/);
    assert.match(lastToolResults(llm.chats[1]!.body)[0]!.content,/Evidence-only-783/);
    assert.doesNotMatch(lastToolResults(llm.chats[3]!.body).at(-1)!.content,/Evidence-only-783/);
    await hub.assignSkill(group.id,info.id,null);
    assert.deepEqual((await hub.getSnapshot(group.id)).group.skillRules,[]);
  } finally {
    if(prior===undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME=prior;
    await hub.close(); await llm.close();
  }
});

test("粘贴识别：new-api 渠道 JSON、.env、随手写的文字", () => {
  const a = parseConnectionBlob('{"_type":"newapi_channel_conn","key":"sk-abcdefgh12345678","url":"https://api.mugua.link"}');
  assert.equal(a?.baseUrl, "https://api.mugua.link");
  assert.equal(a?.apiKey, "sk-abcdefgh12345678");
  assert.ok(a?.vendor);
  const b = parseConnectionBlob("OPENAI_BASE_URL=https://api.deepseek.com/v1\nOPENAI_API_KEY=sk-xyz987654321");
  assert.deepEqual([b?.baseUrl, b?.apiKey, b?.kind, b?.vendor], ["https://api.deepseek.com/v1", "sk-xyz987654321", "openai", "DeepSeek"]);
  const c = parseConnectionBlob("地址 https://open.bigmodel.cn/api/paas/v4/chat/completions ，key：sk-glm1234567890");
  assert.equal(c?.baseUrl, "https://open.bigmodel.cn/api/paas/v4");
  assert.equal(c?.apiKey, "sk-glm1234567890");
  assert.equal(parseConnectionBlob("随便一句话"), null);
});

test("识别：按响应形状判断格式，/v1 有没有都行，两种都支持就都列出来", async () => {
  const both = new FakeLlm({ key: KEY, models: "both" });
  const oa = new FakeLlm({ key: KEY, models: "openai", modelsPath: "/models" });
  const an = new FakeLlm({ key: KEY, models: "anthropic" });
  const none = new FakeLlm({ key: KEY, models: "none" });
  await Promise.all([both.listen(), oa.listen(), an.listen(), none.listen()]);
  try {
    const r1 = await detectFormats(`${both.base}/`, KEY);
    assert.deepEqual(r1.formats.map((f) => f.kind).sort(), ["anthropic", "openai"]);
    const fo = r1.formats.find((f) => f.kind === "openai")!;
    assert.equal(fo.baseUrl, `${both.base}/v1`);
    assert.deepEqual(fo.models.map((m) => m.id), ["m-1", "m-2"]);
    assert.equal(fo.models[0]!.contextWindow, 32000);
    const fa = r1.formats.find((f) => f.kind === "anthropic")!;
    assert.equal(fa.baseUrl, both.base);
    assert.equal(fa.models[0]!.label, "M-1");
    // 用户带了 /v1 也一样
    const r1b = await detectFormats(`${both.base}/v1`, KEY);
    assert.equal(r1b.formats.length, 2);
    assert.equal(r1b.formats.find((f) => f.kind === "anthropic")!.baseUrl, both.base);

    // models 挂在根上（没有 /v1）的 OpenAI 兼容厂商
    const r2 = await detectFormats(oa.base, KEY);
    assert.deepEqual(r2.formats.map((f) => [f.kind, f.baseUrl]), [["openai", oa.base]]);

    const r3 = await detectFormats(an.base, KEY);
    assert.deepEqual(r3.formats.map((f) => f.kind), ["anthropic"]);

    // 没实现 models：识别不出，界面让你手选格式、手填模型
    const r4 = await detectFormats(none.base, KEY);
    assert.equal(r4.formats.length, 0);
    assert.ok(r4.attempts.length >= 2);
    // 探测记录里不带 Key
    assert.ok(!JSON.stringify([r1, r2, r3, r4]).includes(KEY));
  } finally {
    await Promise.all([both.close(), oa.close(), an.close(), none.close()]);
  }
});

test("测试连接：支持工具 / 带 tools 被拒就判为只聊天 / Key 错误不回显", async () => {
  const llm = new FakeLlm({ key: KEY, models: "none" });
  await llm.listen();
  try {
    llm.script.push({ tools: [{ name: "ping", args: { ok: true } }] });
    const ok = await testConnection("openai", `${llm.base}/v1`, KEY, "m-1");
    assert.equal(ok.ok, true);
    assert.equal(ok.toolSupport, "yes");
    assert.ok((llm.chats.at(-1)!.body.max_tokens as number) <= 64, "测试请求要极短");

    llm.script.push({ status: 400, body: { error: { message: "tools is not supported for this model" } } }, { text: "ok" });
    const chat = await testConnection("anthropic", llm.base, KEY, "m-1");
    assert.equal(chat.toolSupport, "no");

    const bad = await testConnection("openai", `${llm.base}/v1`, "sk-wrong-key-000000000", "m-1");
    assert.equal(bad.ok, false);
    assert.match(bad.message, /Key 无效/);
    assert.ok(!bad.message.includes("sk-wrong-key-000000000"));
  } finally {
    await llm.close();
  }
  assert.equal(redactSecrets(`bad key ${KEY}`, [KEY]), "bad key ***");
});

for (const kind of ["openai", "anthropic"] as const) {
  test(kind + " 成员能查阅单节手册，工具被拒后重试改用纯聊天提示", async () => {
    const llm = new FakeLlm({ key: KEY, models: "none" });
    await llm.listen();
    const { hub, group, topicId, events } = await setupHub(llm, kind, "readonly");
    try {
      llm.script.push(
        { tools: [{ name: "member_guide", args: { section: "memory" } }] },
        { text: "查阅成功" },
        { status: 400, body: { error: { message: "tools is not supported for this model" } } },
        { text: "已经降级" },
      );
      for (const answer of ["查阅成功", "已经降级"]) {
        await hub.sendMessage(group.id, topicId, "@Api 帮我找依据");
        await waitFor(() => events.some(e => e.kind === "message" && (e.payload as MessagePayload).text === answer), 5000, answer);
      }
      const result = lastToolResults(llm.chats[1]!.body)[0]!;
      assert.match(result.content, /BGE-M3/);
      assert.doesNotMatch(result.content, /checkpoint/);
      const system = (i: number) => {
        const { system, messages } = llm.chats[i]!.body;
        return JSON.stringify(system ?? (messages as unknown[])[0]);
      };
      assert.match(system(0), /member_guide/);
      assert.match(system(3), /只聊天成员/);
      assert.doesNotMatch(system(3), /member_guide/);
      assert.match(JSON.stringify(llm.chats[0]!.body),/\[群匠\]/);
      assert.doesNotMatch(JSON.stringify(llm.chats[3]!.body),/\[群匠\]/);
      assert.equal((await hub.getSnapshot(group.id)).features?.tools.member_guide?.calls,1);
    } finally {
      await hub.close();
      await llm.close();
    }
  });

  test(kind + " 请求去重保留最后一次 SPEC 全文，改版时保留原始历史", async () => {
    const llm = new FakeLlm({ key: KEY, models: "none" });
    await llm.listen();
    const { hub, root, group, topicId, events } = await setupHub(llm, kind, "readonly");
    try {
      const body = "约定".repeat(6200);
      for (const [i, tag] of ["甲", "甲", "乙"].entries()) {
        writeFileSync(join(root, "SPEC.md"), body + tag);
        llm.script.push({ text: "已收到" + i });
        await hub.sendMessage(group.id, topicId, "@Api 核对" + i);
        await waitFor(() => events.some((e) => e.kind === "message" && (e.payload as MessagePayload).text === "已收到" + i), 5000, "回复");
        const msgs = llm.chats.at(-1)!.body.messages as unknown[];
        assert.ok(JSON.stringify(msgs.at(-1)).includes(body + tag));
        assert.equal(JSON.stringify(msgs).split(body + "甲").length - 1, i === 2 ? 2 : 1);
        assert.equal(JSON.stringify(msgs).includes("全文逐字相同"), i === 1);
      }
    } finally {
      await hub.close();
      await llm.close();
    }
  });

  test(`一整轮工具循环（${kind}）：读文件 → post_message → 写文件被只读档拒绝；用量含缓存；Key 不落明文`, async () => {
    const llm = new FakeLlm({ key: KEY, models: "none" });
    await llm.listen();
    const { hub, events, updates, view, root, topicId, memberId, dataDir } = await setupHub(llm, kind, "readonly");
    try {
      writeFileSync(join(root, "notes.txt"), "暗号是 hello-42\n");
      llm.script.push(
        { text: "我先看看文件。", tools: [{ name: "read_file", args: { path: "notes.txt" } }] },
        (body) => {
          const r = lastToolResults(body);
          assert.equal(r.length, 1);
          assert.match(r[0]!.content, /hello-42/);
          return { tools: [{ name: "post_message", args: { text: "文件里的暗号是 hello-42" } }] };
        },
        { tools: [{ name: "write_file", args: { path: "x.txt", content: "不该写进去" } }] },
        (body) => {
          const r = lastToolResults(body);
          assert.equal(r[0]!.isError, true);
          assert.match(r[0]!.content, /只读/);
          return { text: "写不了，已经在群里说明。" };
        },
      );
      await hub.sendMessage((await hub.listGroups())[0]!.id, topicId, "@Api 看看 notes.txt 里写了什么");
      await waitFor(() => events.some((e) => e.kind === "message" && e.memberId === memberId), 10_000, "成员发言");
      await waitFor(() => (updates.some((u) => u.includes('"turns":1'))), 10_000, "这一轮结束");

      const msg = events.find((e) => e.kind === "message" && e.memberId === memberId)!;
      assert.equal((msg.payload as MessagePayload).text, "文件里的暗号是 hello-42");
      // 发过言之后又调了工具：最后的回答是新结果，代发到群里
      const said = events.filter((e) => e.kind === "message" && e.memberId === memberId).map((e) => (e.payload as MessagePayload).text);
      assert.deepEqual(said, ["文件里的暗号是 hello-42", "写不了，已经在群里说明。"]);
      // 文件工具显示成工具卡，写文件那张是失败的
      const calls = events.filter((e) => e.kind === "tool_call").map((e) => e.payload as { name: string; ok?: boolean });
      assert.deepEqual(calls.map((c) => [c.name, c.ok]), [["read_file", true], ["write_file", false]]);
      assert.ok(!existsSync(join(root, "x.txt")));
      // 只读成员拿不到写文件和跑命令的工具定义
      const tools = (llm.chats[0]!.body.tools as { name?: string; function?: { name: string } }[]).map((t) => t.name ?? t.function!.name);
      assert.ok(tools.includes("read_file") && tools.includes("post_message"));
      assert.ok(!tools.includes("write_file") && !tools.includes("run_command"));
      assert.equal(llm.chats.length, 4);

      const rt = JSON.parse(updates.filter((u) => u.includes('"turns":1')).at(-1)!) as { runtime: { usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number } } };
      if (kind === "openai") assert.deepEqual(rt.runtime.usage, { inputTokens: 400, outputTokens: 40, cachedInputTokens: 160 });
      else assert.deepEqual(rt.runtime.usage, { inputTokens: 360, outputTokens: 40, cachedInputTokens: 120 });

      // Key：界面只看到后 4 位；数据库、事件、密钥文件里都没有明文
      const p = (await hub.listProviders()).find((x) => x.id === view.id)!;
      assert.equal(p.api?.keyHint, "…3456");
      assert.equal(p.label, "假厂商");
      assert.ok(!updates.join("\n").includes(KEY));
      for (const f of readdirSync(dataDir, { recursive: true }) as string[]) {
        const full = join(dataDir, f);
        try {
          assert.ok(!readFileSync(full).includes(KEY), `${f} 里有明文 Key`);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EISDIR") throw e;
        }
      }
      assert.ok(existsSync(join(dataDir, "api-keys.json")));
    } finally {
      await hub.close();
      await llm.close();
    }
  });
}

test("打断：流到一半被打断，请求断开，这一轮结束；之后能接着跑", async () => {
  const llm = new FakeLlm({ key: KEY, models: "none" });
  await llm.listen();
  const { hub, events, updates, topicId, memberId, group } = await setupHub(llm, "openai", "workspace");
  try {
    llm.script.push({ hang: "我正在想……" });
    await hub.sendMessage(group.id, topicId, "@Api 写一篇长文");
    await waitFor(() => updates.some((u) => u.includes('"type":"stream"') && u.includes("我正在想")), 10_000, "开始流式输出");
    await hub.interruptMember(memberId);
    await waitFor(() => llm.aborted === 1, 5000, "请求被断开");
    await waitFor(() => updates.some((u) => u.includes('"turns":1')), 5000, "这一轮结束");

    llm.script.push({ text: "这次说完了" });
    await hub.sendMessage(group.id, topicId, "@Api 再来");
    await waitFor(() => events.some((e) => e.kind === "message" && e.memberId === memberId && (e.payload as MessagePayload).text === "这次说完了"), 10_000, "第二轮");
    // 第二轮的历史里带着被打断的那一轮（合法的消息序列）
    const msgs = llm.chats.at(-1)!.body.messages as { role: string }[];
    assert.deepEqual(msgs.map((m) => m.role), ["system", "user", "assistant", "user"]);
  } finally {
    await hub.close();
    await llm.close();
  }
});

test("429 有限次重试并在工作日志里显示；写工作区成员能写文件", async () => {
  const llm = new FakeLlm({ key: KEY, models: "none" });
  await llm.listen();
  const { hub, events, root, topicId, memberId, group } = await setupHub(llm, "anthropic", "workspace");
  try {
    llm.script.push(
      { status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "slow down" } } },
      { tools: [{ name: "write_file", args: { path: "docs/hello.txt", content: "hi" } }] },
      { text: "写好了 docs/hello.txt" },
    );
    await hub.sendMessage(group.id, topicId, "@Api 写个文件");
    await waitFor(() => events.some((e) => e.kind === "message" && e.memberId === memberId), 10_000, "兜底发言");
    assert.ok(events.some((e) => e.kind === "worklog" && /429.*1\/3 次重试/.test(JSON.stringify(e.payload))));
    assert.equal(readFileSync(join(root, "docs", "hello.txt"), "utf8"), "hi");
    // 不建仓库的群：列出改了哪些文件
    await waitFor(() => events.some((e) => e.kind === "artifact"), 5000, "改动清单");
  } finally {
    await hub.close();
    await llm.close();
  }
});

test("命令审批档：run_command 弹审批卡，拒绝后模型收到错误", async () => {
  const llm = new FakeLlm({ key: KEY, models: "none" });
  await llm.listen();
  const { hub, events, topicId, group } = await setupHub(llm, "openai", "exec");
  try {
    llm.script.push({ tools: [{ name: "run_command", args: { command: "echo hi" } }] }, (body) => {
      assert.match(lastToolResults(body)[0]!.content, /拒绝/);
      return { text: "好的，不跑了" };
    });
    await hub.sendMessage(group.id, topicId, "@Api 跑个命令");
    await waitFor(() => events.some((e) => e.kind === "approval"), 10_000, "审批卡");
    const card = events.find((e) => e.kind === "approval")!;
    assert.match(JSON.stringify(card.payload), /echo hi/);
    await hub.decideApproval(card.id, "deny");
    await waitFor(() => events.some((e) => e.kind === "message" && (e.payload as MessagePayload).text === "好的，不跑了"), 10_000, "收尾");
  } finally {
    await hub.close();
    await llm.close();
  }
});

test("编辑、删除接入：有成员在用时先提示；重启后 Key 还能解开", async () => {
  const llm = new FakeLlm({ key: KEY, models: "none" });
  await llm.listen();
  const { hub, view, dataDir } = await setupHub(llm, "openai", "readonly");
  try {
    const edited = await hub.saveApiProvider({ id: view.id, vendor: "改了名", baseUrl: `${llm.base}/v1`, kind: "openai", models: [{ id: "m-1" }, { id: "m-2" }] });
    assert.equal(edited.label, "改了名");
    assert.equal(edited.api?.keyHint, "…3456", "不填 Key 时沿用原来的");
    assert.deepEqual(edited.models.map((m) => m.id), ["m-1", "m-2"]);
    await assert.rejects(hub.saveApiProvider({ vendor: "x", baseUrl: llm.base, apiKey: "sk-****", kind: "openai", models: [{ id: "a" }] }), /打了码/);

    const r = await hub.deleteApiProvider(view.id);
    assert.equal(r.deleted, false);
    assert.deepEqual(r.usedBy, [{ groupName: "API 群", memberName: "Api" }]);
    assert.ok((await hub.listProviders()).some((p) => p.id === view.id));
  } finally {
    await hub.close();
  }
  // 重启：从数据库和密钥文件恢复
  const hub2 = new Hub({ dbPath: join(dataDir, "hub.db"), adapters: [], modelsFile: join(tmp("awg-api-models-"), "models.json"), watchModels: false, secrets: box });
  await hub2.start();
  try {
    const p = (await hub2.listProviders()).find((x) => x.id === view.id)!;
    assert.equal(p.api?.keyHint, "…3456");
    const d = await hub2.detectApiProvider({ baseUrl: llm.base, providerId: view.id });
    assert.equal(d.formats.length, 0);
    const r = await hub2.deleteApiProvider(view.id, true);
    assert.equal(r.deleted, true);
    assert.ok(!(await hub2.listProviders()).some((x) => x.id === view.id));
    assert.ok(!readFileSync(join(dataDir, "api-keys.json"), "utf8").includes(view.id));
  } finally {
    await hub2.close();
    await llm.close();
  }
});

test("没有加密器时拒绝保存 Key", async () => {
  const hub = new Hub({ dbPath: join(tmp("awg-api-db-"), "hub.db"), adapters: [], modelsFile: join(tmp("awg-api-models-"), "models.json"), watchModels: false });
  await hub.start();
  try {
    await assert.rejects(hub.saveApiProvider({ vendor: "x", baseUrl: "http://127.0.0.1:9", apiKey: KEY, kind: "openai", models: [{ id: "a" }] }), /不能加密/);
  } finally {
    await hub.close();
  }
});

test("只有 API 模型、没有任何 CLI：API 成员当主持人，派活给另一个 API 成员，对方醒来干完回话", async () => {
  const llm = new FakeLlm({ key: KEY, models: "none" });
  await llm.listen();
  process.env.AIWG_WORKSPACES ??= tmp("awg-api-ws-");
  const hub = new Hub({
    dbPath: join(tmp("awg-api-db-"), "hub.db"),
    adapters: [],
    modelsFile: join(tmp("awg-api-models-"), "models.json"),
    watchModels: false,
    secrets: box,
    apiRetryBaseMs: 5,
  });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
  });
  try {
    const view = await hub.saveApiProvider({ vendor: "只有 API", baseUrl: `${llm.base}/v1`, apiKey: KEY, kind: "openai", models: [{ id: "m-1" }] });
    // 应用里能选的接入方式只有这一家
    assert.deepEqual((await hub.listProviders()).map((p) => p.id), [view.id]);
    const base = { providerId: view.id, model: "m-1", effort: "medium" as const, roleExtra: "" };
    const host: MemberDraft = { ...base, name: "Host", roleIds: ["host"], permissionTier: "readonly" };
    const worker: MemberDraft = { ...base, name: "Worker", roleIds: ["implementer"], permissionTier: "workspace" };
    const root = join(tmp("awg-api-proj-"), "proj");
    const group = await hub.createGroup({ name: "纯 API 群", rootDir: root, goal: "写 hello", dispatchMode: "auto", members: [host, worker], hostIndex: 0, useGit: false });
    const snap = await hub.getSnapshot(group.id);
    const hostId = snap.members.find((m) => m.name === "Host")!.id;
    const workerId = snap.members.find((m) => m.name === "Worker")!.id;
    assert.equal(snap.group.hostMemberId, hostId);

    // 同一家默认同时只跑 1 个成员：主持人这一轮跑完，Worker 才开跑，脚本按顺序取
    llm.script.push(
      { tools: [{ name: "create_task", args: { title: "写 hello.txt", owner: "Worker", acceptance: "文件里有 hi" } }] },
      (body) => {
        assert.equal(lastToolResults(body)[0]!.isError, false, "主持人能用 create_task");
        return { text: "已派给 Worker。" };
      },
      { tools: [{ name: "write_file", args: { path: "hello.txt", content: "hi\n" } }] },
      { tools: [{ name: "post_message", args: { text: "hello.txt 写好了" } }] },
      { text: "完成。" },
    );
    await hub.sendMessage(group.id, snap.topics[0]!.id, "帮我在项目里写个 hello.txt");
    await waitFor(() => events.some((e) => e.kind === "message" && e.memberId === workerId), 15_000, "Worker 发言");
    assert.equal(readFileSync(join(root, "hello.txt"), "utf8"), "hi\n");
    const tasks = (await hub.getSnapshot(group.id)).tasks;
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.ownerId, workerId);
  } finally {
    await hub.close();
    await llm.close();
  }
});

for (const policy of ["smart", "isolated", "fresh"] as const) test(`换站不复用旧 Key，按 ${policy} 策略处理历史`, async () => {
  const old = new FakeLlm({ key: KEY, models: "none" });
  const next = new FakeLlm({ key: "different-test-key", models: "none" });
  await Promise.all([old.listen(), next.listen()]);
  const { hub, group, view, topicId, events } = await setupHub(old, "openai", "readonly");
  try {
    if (policy !== "smart") await hub.updateGroup(group.id, { sessionPolicy: policy });
    const options = { id: view.id, baseUrl: next.base + "/v1", vendor: "切站", kind: "openai" as const, models: [{ id: "m-1" }] };
    const probe = { providerId: view.id, baseUrl: options.baseUrl };
    await assert.rejects(hub.detectApiProvider(probe), /地址已变化/);
    await assert.rejects(hub.testApiProvider({ ...probe, kind: "openai", model: "m-1" }), /地址已变化/);
    await assert.rejects(hub.saveApiProvider(options), /地址已变化/);
    await assert.rejects(hub.detectApiProvider({ ...probe, baseUrl: old.base + "/tenant-b" }), /地址已变化/);
    old.script.push({ text: "旧会话独有的回答" });
    await hub.sendMessage(group.id, topicId, "@Api 旧会话独有的问题");
    await waitFor(() => events.some((e) => e.memberId && e.kind === "message"));
    await hub.saveApiProvider({ ...options, apiKey: "different-test-key" });
    next.script.push({ text: "切换成功" });
    await hub.sendMessage(group.id, topicId, "@Api 新站点");
    await waitFor(() => next.chats.length > 0);
    const body = JSON.stringify(next.chats[0]!.body.messages);
    assert.equal(body.includes("旧会话独有的回答"), policy === "smart");
    assert.ok(!body.includes(KEY));
    assert.equal(old.chats.length, 1);
  } finally { await hub.close(); await old.close(); await next.close(); }
});

test("换站时数据库和密钥文件版本不一致，重启后拒绝用错 Key", async () => {
  const { ApiProviderStore } = await import("../src/hub/api-providers.js");
  const { Store } = await import("../src/hub/store.js");
  const file = join(tmp("api-stale-"), "keys.json");
  const db = new Store(":memory:");
  try {
    const store = new ApiProviderStore(db, file, box);
    const config = { id: "api-a", vendor: "a", baseUrl: "https://one.invalid/v1", kind: "openai" as const,
      models: [], maxSteps: 3, maxOutputTokens: 100, toolSupport: {}, createdAt: 1 };
    store.save(config, KEY);
    const previous = readFileSync(file);
    store.save({ ...config, baseUrl: "https://two.invalid/v1" }, "replacement");
    writeFileSync(file, previous);
    assert.throws(() => new ApiProviderStore(db, file, box).key(config.id), /地址不一致/);
  } finally { db.close(); }
});

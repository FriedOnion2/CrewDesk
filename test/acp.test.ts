import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { genericMode } from "../src/adapters/agy.js";
import { quoteWinArg } from "../src/adapters/agy/process.js";
import { Hub } from "../src/hub/hub.js";
import { formatArgs, parseArgs } from "../src/shared/acp-agents.js";
import type { GroupEvent, MessagePayload } from "../src/shared/types.js";
import { waitFor } from "./fake-adapter.js";

const AGENT = join(import.meta.dirname, "fixtures", "fake-acp-agent.mjs");
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

test("ACP 参数拆分、引号和会话模式", () => {
  assert.deepEqual(parseArgs(`--experimental-acp  -m "gemini 3" ''`), ["--experimental-acp", "-m", "gemini 3", ""]);
  assert.deepEqual(parseArgs(formatArgs(["a b", "c", ""])), ["a b", "c", ""]);
  assert.equal(quoteWinArg("plain"), "plain");
  assert.equal(quoteWinArg("C:/Program Files/x"), '"C:/Program Files/x"');
  assert.equal(quoteWinArg('a"b&c'), '"a""b&c"');
  // 不会选跳过审批的模式
  assert.equal(genericMode("readonly", ["yolo", "default", "acceptEdits"]), "default");
  assert.equal(genericMode("workspace", ["yolo", "default", "acceptEdits"]), "acceptEdits");
  assert.equal(genericMode("workspace", ["auto_edit", "yolo"]), "auto_edit");
  assert.equal(genericMode("exec", ["yolo", "bypassPermissions"]), undefined);
});

test("自定义 ACP 智能体：测试启动、保存、拉进群跑一轮、删除", async () => {
  process.env.AIWG_WORKSPACES ??= tmp("awg-acp-ws-");
  const hub = new Hub({
    dbPath: join(tmp("awg-acp-db-"), "hub.db"),
    adapters: [],
    modelsFile: join(tmp("awg-acp-models-"), "models.json"),
    watchModels: false,
    acpProbeTimeoutMs: 15_000,
  });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
  });
  try {
    // 测试启动：只握手 + 开空会话，读到模型和模式
    const t = await hub.testAcpAgent({ name: "", command: process.execPath, args: [AGENT] });
    assert.equal(t.ok, true, t.error);
    assert.equal(t.agentName, "Fake ACP");
    assert.equal(t.httpMcp, true);
    assert.deepEqual(t.models, ["m1", "m2"]);
    assert.ok(t.modes.includes("yolo"));
    const noHttp = await hub.testAcpAgent({ name: "x", command: process.execPath, args: [AGENT, "--no-http"] });
    assert.equal(noHttp.ok, true);
    assert.equal(noHttp.httpMcp, false);
    const bad = await hub.testAcpAgent({ name: "x", command: join(tmpdir(), "definitely-missing-acp.exe"), args: [] });
    assert.equal(bad.ok, false);
    assert.ok(bad.error);

    const view = await hub.saveAcpAgent({ name: "假智能体", command: process.execPath, args: [AGENT], models: t.models });
    assert.ok(view.id.startsWith("acp-"));
    assert.equal(view.label, "假智能体");
    assert.deepEqual(view.acp?.args, [AGENT]);

    const group = await hub.createGroup({
      name: "ACP 群",
      rootDir: join(tmp("awg-acp-proj-"), "proj"),
      goal: "试试",
      dispatchMode: "auto",
      members: [{ providerId: view.id, name: "Gem", model: "m2", effort: "low", roleIds: ["advisor"], roleExtra: "", permissionTier: "workspace" }],
    });
    const snap = await hub.getSnapshot(group.id);
    const gem = snap.members[0]!;
    await hub.sendMessage(group.id, snap.topics[0]!.id, "@Gem 你好");
    await waitFor(
      () => events.some((e) => e.kind === "message" && e.memberId === gem.id),
      20_000,
      "ACP 成员回话",
    );
    const reply = (events.find((e) => e.kind === "message" && e.memberId === gem.id)!.payload as MessagePayload).text;
    // 选的模型生效；写工作区成员用 acceptEdits，不会选 yolo；群聊 MCP 以 HTTP 加令牌挂上
    assert.match(reply, /model=m2/);
    assert.match(reply, /mode=acceptEdits/);
    assert.match(reply, /group_chat:http:auth/);

    // 还有成员在用：不带 force 不删
    const r1 = await hub.deleteAcpAgent(view.id);
    assert.equal(r1.deleted, false);
    assert.equal(r1.usedBy[0]?.memberName, "Gem");
    const r2 = await hub.deleteAcpAgent(view.id, true);
    assert.equal(r2.deleted, true);
  } finally {
    await hub.close();
  }
});

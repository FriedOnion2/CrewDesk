import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import { isPrivateAddress } from "../src/hub/remote.js";
import type { ApprovalPayload, GroupEvent, MemberDraft } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

test("只接受局域网地址", () => {
  for (const a of ["127.0.0.1", "::1", "10.1.2.3", "192.168.1.5", "172.16.0.1", "172.31.255.1", "::ffff:192.168.0.2", "fe80::1", "fd12::1", "169.254.1.1"]) {
    assert.equal(isPrivateAddress(a), true, a);
  }
  for (const a of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "100.64.0.1", "2001:db8::1", "::ffff:1.1.1.1", undefined, ""]) {
    assert.equal(isPrivateAddress(a), false, String(a));
  }
});

test("手机远程审批：扫码页、令牌、批准、派活、急停、换链接、关闭", async () => {
  process.env.AIWG_WORKSPACES ??= tmp("awg-remote-ws-");
  const adapter = new FakeAdapter();
  let decision = "";
  adapter.scripts.set("Astra", async (c) => {
    decision = await c.tool("request_approval", { action: "联网查文档", reason: "要看 API" });
    c.say("好");
  });
  const draft = (name: string): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["advisor"], roleExtra: "", permissionTier: "readonly" });
  const hub = new Hub({
    dbPath: join(tmp("awg-remote-db-"), "hub.db"),
    adapters: [adapter],
    modelsFile: join(tmp("awg-remote-models-"), "models.json"),
    watchModels: false,
    remoteHost: "127.0.0.1",
  });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
  });
  try {
    const group = await hub.createGroup({ name: "远程群", rootDir: join(tmp("awg-remote-proj-"), "proj"), goal: "试试", dispatchMode: "auto", members: [draft("Astra")] });
    const topicId = (await hub.getSnapshot(group.id)).topics[0]!.id;

    assert.equal((await hub.getRemoteStatus()).enabled, false);
    const st = await hub.setRemoteEnabled(true, 1);
    assert.equal(st.enabled, true);
    const url = st.urls[0]!;
    const base = new URL(url).origin;
    const token = url.split("/").pop()!;
    const call = (path: string, opts: { token?: string; body?: unknown } = {}) =>
      fetch(base + path, {
        method: opts.body ? "POST" : "GET",
        headers: {
          ...(opts.token !== undefined ? { Authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
      });

    // 页面：令牌对才给；不缓存、带 CSP
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /等你处理/);
    assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.equal((await fetch(`${base}/m/wrong-token`)).status, 404);
    // 接口要请求头里的令牌
    assert.equal((await call("/api/inbox")).status, 401);
    assert.equal((await call("/api/inbox", { token: "nope" })).status, 401);

    // 成员申请审批 → 手机上看得到 → 批准 → 成员拿到结果，群里留手机记录
    await hub.sendMessage(group.id, topicId, "@Astra 查一下");
    await waitFor(() => events.some((e) => e.kind === "approval"), 8000, "审批卡");
    const inbox = (await (await call("/api/inbox", { token })).json()) as { items: { key: string; kind: string; groupName: string; memberName: string; title: string }[]; groups: { id: string; frozen: boolean }[] };
    assert.equal(inbox.items.length, 1);
    assert.equal(inbox.items[0]!.kind, "approval");
    assert.equal(inbox.items[0]!.groupName, "远程群");
    assert.equal(inbox.items[0]!.memberName, "Astra");
    const r = await call("/api/act", { token, body: { key: inbox.items[0]!.key, action: "allow" } });
    assert.equal(r.status, 200);
    await waitFor(() => decision !== "", 8000, "成员拿到批复");
    assert.equal(decision, "用户已批准");
    const ap = events.find((e) => e.kind === "approval")!;
    assert.equal(((await hub.getSnapshot(group.id)).events.find((e) => e.id === ap.id)!.payload as ApprovalPayload).decision, "allow");
    assert.ok(events.some((e) => e.kind === "system" && /（手机）批准了 Astra 的请求/.test((e.payload as { text: string }).text)));
    // 已处理的再点：报错
    assert.equal((await call("/api/act", { token, body: { key: inbox.items[0]!.key, action: "allow" } })).status, 400);
    // 非 JSON 不收
    assert.equal((await fetch(base + "/api/act", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain" }, body: "{}" })).status, 400);

    // 急停
    assert.equal((await call("/api/act", { token, body: { groupId: group.id, action: "stop" } })).status, 200);
    assert.equal((await hub.getSnapshot(group.id)).group.frozen, true);
    assert.ok(events.some((e) => e.kind === "system" && /（手机）急停了本群/.test((e.payload as { text: string }).text)));

    // 换链接：旧令牌失效
    const rotated = await hub.rotateRemoteLink();
    const token2 = rotated.urls[0]!.split("/").pop()!;
    assert.notEqual(token2, token);
    assert.equal((await call("/api/inbox", { token })).status, 401);
    assert.equal((await call("/api/inbox", { token: token2 })).status, 200);

    // 认错太多次：这个来源被锁一会儿，连对的令牌也不行
    for (let i = 0; i < 8; i++) await call("/api/inbox", { token: "bad" });
    assert.equal((await call("/api/inbox", { token: token2 })).status, 429);

    // 关掉：连不上
    assert.equal((await hub.setRemoteEnabled(false)).enabled, false);
    await assert.rejects(fetch(base + "/api/inbox"));
  } finally {
    await hub.close();
  }
});

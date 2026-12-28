import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";

async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

test("成员通过令牌发言，群记录带上身份", async () => {
  const hub = new GroupMcpServer();
  await hub.listen();
  try {
    const token = hub.issueToken("m1", "Astra");
    const client = await connect(hub.url, token);
    const tools = await client.listTools();
    assert.deepEqual(
      tools.tools.map((t) => t.name).sort(),
      ["cancel_task", "capture_page", "compact_spec", "conclude_discussion", "create_task", "hand_off", "member_guide", "post_message", "read_context", "read_history", "read_spec", "request_approval", "schedule_wake", "search_history", "share_artifact", "steer_member", "update_task"],
    );
    const index = await client.callTool({ name: "member_guide", arguments: {} });
    assert.match(JSON.stringify(index.content), /群匠成员手册/);
    const tasks = await client.callTool({ name: "member_guide", arguments: { section: "tasks" } });
    assert.match(JSON.stringify(tasks.content), /checkpoint/);
    assert.doesNotMatch(JSON.stringify(tasks.content), /compact_spec/);
    assert.deepEqual(hub.history(), []);
    await client.callTool({ name: "post_message", arguments: { text: "开工了", mentions: ["Claude"] } });
    const [post] = hub.history();
    assert.equal(post?.memberName, "Astra");
    assert.equal(post?.body.text, "开工了");
    assert.deepEqual(post?.body.mentions, ["Claude"]);
    await client.close();
  } finally {
    await hub.close();
  }
});

test("没有令牌的请求被拒绝", async () => {
  const hub = new GroupMcpServer();
  await hub.listen();
  try {
    const res = await fetch(hub.url, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    assert.equal(res.status, 401);
  } finally {
    await hub.close();
  }
});

test("审批请求阻塞到用户批复", async () => {
  const hub = new GroupMcpServer();
  await hub.listen();
  try {
    const client = await connect(hub.url, hub.issueToken("m2", "Sol"));
    hub.onPost((p) => {
      if (p.kind === "approval_request") setTimeout(() => hub.resolveApproval(p.seq, "allow"), 20);
    });
    const r = await client.callTool({ name: "request_approval", arguments: { action: "npm install zod", reason: "需要校验" } });
    const content = r.content as Array<{ type: string; text: string }>;
    assert.equal(content[0]?.text, "用户已批准");
    await client.close();
  } finally {
    await hub.close();
  }
});

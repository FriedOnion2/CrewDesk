// 测试用的假 ACP 智能体：stdio 上一行一个 JSON-RPC。不调任何模型。
// 参数：--no-http 表示不支持 HTTP MCP。
import { createInterface } from "node:readline";

const http = !process.argv.includes("--no-http");
const sessions = new Map();
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const options = (s) => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: s.model, options: [{ value: "m1", name: "M1" }, { value: "m2", name: "M2" }] },
  { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: s.mode, options: [{ value: "default", name: "Ask" }, { value: "acceptEdits", name: "Accept edits" }, { value: "yolo", name: "Yolo" }] },
];

// 启动时往 stdout 打一行非 JSON 的噪声，确认客户端会忽略
process.stdout.write("fake-acp booting...\n");

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const { id, method, params } = msg;
  if (method === undefined) return; // 客户端的回应
  const reply = (result) => send({ id, result });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: false, mcpCapabilities: { http, sse: false }, promptCapabilities: {} },
        agentInfo: { name: "fake-acp", title: "Fake ACP", version: "0.0.1" },
        authMethods: [],
      });
    case "session/new": {
      const sid = "s" + (sessions.size + 1);
      const s = { model: "m1", mode: "default", mcp: (params.mcpServers ?? []).map((m) => `${m.name}:${m.type ?? "stdio"}:${(m.headers ?? []).some((h) => h.name === "Authorization") ? "auth" : "noauth"}`) };
      sessions.set(sid, s);
      return reply({ sessionId: sid, configOptions: options(s) });
    }
    case "session/set_config_option": {
      const s = sessions.get(params.sessionId);
      if (params.configId === "model") s.model = params.value;
      if (params.configId === "mode") s.mode = params.value;
      return reply({ configOptions: options(s) });
    }
    case "session/prompt": {
      const s = sessions.get(params.sessionId);
      send({
        method: "session/update",
        params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `收到：model=${s.model} mode=${s.mode} mcp=${s.mcp.join(",")}` } } },
      });
      return reply({ stopReason: "end_turn" });
    }
    case "session/close":
      return reply({});
    case "session/cancel":
      return;
    default:
      return send({ id, error: { code: -32601, message: "method not found: " + method } });
  }
});

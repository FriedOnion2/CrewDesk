import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCleanCodexHome, cleanModeOverrides, PROVIDER_KEY_ENV } from "../src/adapters/codex/isolation.js";

const SAMPLE = `
model = "gpt-6.2-sol"
[plugins."browser@openai-bundled"]
enabled = true
[plugins."pdf@openai-primary-runtime"]
enabled = true
[mcp_servers]
[mcp_servers.node_repl]
command = "x"
[mcp_servers.node_repl.env]
A = "1"
[mcp_servers.rea]
command = "npx"
[mcp_servers."group_chat"]
url = "http://127.0.0.1:1/mcp"
`;

test("干净模式关掉所有插件和其他 MCP 服务器，保留群聊", () => {
  assert.deepEqual(cleanModeOverrides("group_chat", SAMPLE), [
    "plugins.browser@openai-bundled.enabled=false",
    "plugins.pdf@openai-primary-runtime.enabled=false",
    "mcp_servers.node_repl.enabled=false",
    "mcp_servers.rea.enabled=false",
  ]);
});

test("空配置不产生覆盖", () => {
  assert.deepEqual(cleanModeOverrides("group_chat", ""), []);
});

const PROVIDER = `
model = "gpt-6.2-sol"
model_provider = "custom"
model_catalog_json = 'C:\\cat.json'
notify = ["x.exe"]
approval_policy = "never"
[model_providers.custom]
base_url = "https://example.test/v1"
wire_api = "responses"
experimental_bearer_token = "sk-test-123"
[plugins."browser@openai-bundled"]
enabled = true
[mcp_servers.rea]
command = "npx"
[windows]
sandbox = "elevated"
[sandbox_workspace_write]
network_access = true
`;

test("独立 home 只带 provider 和模型表，密钥改走环境变量", () => {
  const built = buildCleanCodexHome(PROVIDER);
  assert.ok(built);
  assert.deepEqual(built.env, { [PROVIDER_KEY_ENV]: "sk-test-123" });
  assert.ok(!built.configToml.includes("sk-test-123"), "密钥不落盘");
  assert.match(built.configToml, /env_key = "AIWG_CODEX_PROVIDER_KEY"/);
  assert.match(built.configToml, /model_catalog_json = 'C:\\cat\.json'/);
  assert.match(built.configToml, /^notify = \[\]$/m);
  assert.match(built.configToml, /\[windows\]\nsandbox = "unelevated"\n/);
  for (const gone of ["x.exe", "approval_policy", "plugins", "mcp_servers", "network_access", '"elevated"']) {
    assert.ok(!built.configToml.includes(gone), `不应带上 ${gone}`);
  }
});

test("用 OpenAI 账号登录时不建独立 home", () => {
  assert.equal(buildCleanCodexHome(`model = "gpt-6.2-sol"\n[plugins."a@b"]\n`), null);
});

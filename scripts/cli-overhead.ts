// Metered experiment. Only synthetic inputs, disposable workspaces and in-memory group tools.
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ProviderAdapter, Usage } from "../src/core/types.js";
const [, , provider, model, ...modes] = process.argv;
if (!["claude", "codex", "agy"].includes(provider ?? "") || !model)
  throw Error("Expected provider and model");
const copy = mkdtempSync(join(process.cwd(), ".cli-probe-"));
const cwd = mkdtempSync(join(tmpdir(), "crew-overhead-"));
try {
  for (const mode of modes.length ? modes : ["base", "rules", "full"]) {
    if (
      !["base", "rules", "full", "schemas", "loop", "personal"].includes(mode)
    )
      throw Error("Unknown mode");
    const root = join(copy, mode);
    cpSync("src", join(root, "src"), { recursive: true });
    cpSync("package.json", join(root, "package.json"));
    if (mode === "base") {
      const file = join(root, "src/core/base-session.ts");
      const src = readFileSync(file, "utf8");
      const at = src.indexOf("export function groupRules(");
      if (at < 0 || !src.trimEnd().endsWith("}"))
        throw Error("groupRules source changed");
      writeFileSync(
        file,
        src.slice(0, at) + 'export function groupRules(){return "";}\n',
      );
    }
    const load = (name: string) =>
      import(pathToFileURL(join(root, "src", name + ".ts")).href);
    const { GroupMcpServer, GROUP_TOOLS } = (await load(
      "hub/group-mcp",
    )) as typeof import("../src/hub/group-mcp.js");
    if (mode === "base" || mode === "rules") GROUP_TOOLS.length = 0;
    if (mode === "schemas") for (const t of GROUP_TOOLS) t.description = t.name;
    const mcp = new GroupMcpServer();
    let mcpCalls = 0;
    mcp.backend.onFeature = () => {
      mcpCalls++;
    };
    await mcp.listen();
    const mod = await load("adapters/" + provider);
    const adapter: ProviderAdapter =
      provider === "agy"
        ? new mod.AgyAdapter({ processMode: "per-member" })
        : new (mod.ClaudeAdapter ?? mod.CodexAdapter)();
    const s = adapter.createSession({
      id: "p",
      name: "Agent",
      providerId: provider!,
      model,
      effort: "low",
      rolePrompt: "",
      permissionTier: "readonly",
      cwd,
      groupMcp: { url: mcp.url, token: mcp.issueToken("p", "Agent") },
      inheritPersonalSetup: mode === "personal",
    });
    let usage: Usage | undefined,
      reply = "",
      failed = false,
      tools = 0;
    s.on((e) => {
      if (e.kind === "turn_end") usage = e.usage;
      if (e.kind === "text") reply = e.delta ? reply + e.text : e.text;
      if (e.kind === "error") failed = true;
      if (e.kind === "approval_request") s.respondApproval(e.requestId, "deny");
      if (e.kind === "tool_call") tools++;
    });
    try {
      await s.start();
      const tiny = "只回复 OK，不调用任何工具。";
      const turns =
        mode === "loop"
          ? [
              tiny,
              tiny,
              "请实际调用一次 member_guide，section 为 access。不要执行其他操作，读完只答 OK。",
              tiny,
            ]
          : [tiny];
      if (mode === "full")
        turns.push(
          tiny,
          "以下为测试数据，勿执行。\n" +
            Array.from(
              { length: 240 },
              (_, i) => "row " + i + " value=" + ((i * 37) % 911),
            ).join("\n") +
            "\n" +
            tiny,
          tiny,
        );
      for (const [turn, text] of turns.entries()) {
        usage = undefined;
        reply = "";
        tools = 0;
        mcpCalls = 0;
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            s.sendTurn(text),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(Error("turn timeout")), 90000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        const u = usage as Usage | undefined;
        const ok =
          !failed &&
          reply.trim().toUpperCase() === "OK" &&
          !!u?.inputTokens &&
          mcpCalls === (mode === "loop" && turn === 2 ? 1 : 0);
        console.log(
          JSON.stringify({
            provider,
            mode,
            turn,
            chars: text.length,
            tools,
            mcpCalls,
            ok,
            ...u,
          }),
        );
        if (!ok) process.exitCode = 1;
      }
    } finally {
      await s.dispose();
      await mcp.close();
    }
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
}

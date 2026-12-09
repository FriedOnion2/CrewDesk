// Anthropic Messages 线格式：用官方 @anthropic-ai/sdk，baseURL 指向厂商（SDK 自己会加 /v1/messages）。
import Anthropic from "@anthropic-ai/sdk";
import type { ContentBlockParam, MessageParam, RawMessageStreamEvent, Tool } from "@anthropic-ai/sdk/resources/messages";
import { parseArgs, type NeutralMessage, type StepCallbacks, type StepRequest, type StepResult, type StopKind, type WireClient, type WireConfig } from "./neutral.js";

/** Anthropic 要求 user / assistant 交替：工具结果算 user，相邻的同角色消息合并成一条 */
export function toAnthropicMessages(messages: NeutralMessage[]): MessageParam[] {
  const out: MessageParam[] = [];
  const push = (role: "user" | "assistant", blocks: ContentBlockParam[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) (last.content as ContentBlockParam[]).push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") push("user", [{ type: "text", text: m.text || "（空）" }]);
    else if (m.role === "assistant") {
      const blocks: ContentBlockParam[] = [];
      if (m.text.trim()) blocks.push({ type: "text", text: m.text });
      for (const c of m.toolCalls) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
      if (!blocks.length) blocks.push({ type: "text", text: "（无）" });
      push("assistant", blocks);
    } else {
      push(
        "user",
        m.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.content || "（空）", ...(r.isError ? { is_error: true } : {}) })),
      );
    }
  }
  // 工具结果之后紧跟的文字（插话）要排在 tool_result 后面，这里已经是按顺序 push 的
  return out;
}

function stopOf(reason: string | null | undefined): StopKind {
  if (reason === "end_turn" || reason === "stop_sequence") return "end";
  if (reason === "tool_use") return "tool_use";
  if (reason === "max_tokens") return "max_tokens";
  return reason ? "other" : "end";
}

export class AnthropicWire implements WireClient {
  private readonly client: Anthropic;

  constructor(cfg: WireConfig) {
    this.client = new Anthropic({
      apiKey: cfg.apiKey,
      baseURL: cfg.baseUrl,
      // SDK 默认只发 Authorization: Bearer；兼容厂商多数认 x-api-key，两个都带上。
      // 版本号用最通用的 2023-06-01，各家兼容实现都认它
      defaultHeaders: { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01" },
      maxRetries: 0,
      timeout: 10 * 60_000,
      ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
    });
  }

  async step(req: StepRequest, cb: StepCallbacks): Promise<StepResult> {
    const tools: Tool[] = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Tool["input_schema"] }));
    const stream = await this.client.messages.create(
      {
        model: req.model,
        max_tokens: req.maxOutputTokens || 8192,
        ...(req.system ? { system: req.system } : {}),
        messages: toAnthropicMessages(req.messages),
        ...(tools.length ? { tools } : {}),
        stream: true,
      },
      { signal: req.signal },
    );
    let text = "";
    let stopReason: string | null | undefined;
    const blocks = new Map<number, { kind: "text" | "tool" | "other"; id: string; name: string; json: string }>();
    const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    let base = { input: 0, read: 0, write: 0 };
    for await (const ev of stream as AsyncIterable<RawMessageStreamEvent>) {
      switch (ev.type) {
        case "message_start": {
          const u = ev.message.usage;
          base = { input: u.input_tokens ?? 0, read: u.cache_read_input_tokens ?? 0, write: u.cache_creation_input_tokens ?? 0 };
          usage.outputTokens = u.output_tokens ?? 0;
          break;
        }
        case "content_block_start": {
          const b = ev.content_block;
          if (b.type === "tool_use") {
            blocks.set(ev.index, { kind: "tool", id: b.id, name: b.name, json: "" });
            cb.onToolStart?.(String(ev.index), b.name);
          }
          else if (b.type === "text") {
            blocks.set(ev.index, { kind: "text", id: "", name: "", json: "" });
            if (b.text) {
              text += b.text;
              cb.onText(b.text);
            }
          } else blocks.set(ev.index, { kind: "other", id: "", name: "", json: "" });
          break;
        }
        case "content_block_delta": {
          const d = ev.delta;
          if (d.type === "text_delta") {
            text += d.text;
            cb.onText(d.text);
          } else if (d.type === "input_json_delta") {
            const b = blocks.get(ev.index);
            if (b) b.json += d.partial_json;
            cb.onToolArgs?.(String(ev.index), d.partial_json);
          } else if (d.type === "thinking_delta") cb.onReasoning?.(d.thinking);
          break;
        }
        case "message_delta": {
          stopReason = ev.delta.stop_reason ?? stopReason;
          const u = ev.usage;
          // message_delta 里的用量是累计值；有的兼容实现只在这里给输入
          if (u.input_tokens != null) base.input = u.input_tokens;
          if (u.cache_read_input_tokens != null) base.read = u.cache_read_input_tokens;
          if (u.cache_creation_input_tokens != null) base.write = u.cache_creation_input_tokens;
          if (u.output_tokens != null) usage.outputTokens = u.output_tokens;
          break;
        }
        default:
          break;
      }
    }
    // Anthropic 的 input_tokens 不含缓存：和其他接入方式统一成「总输入」
    usage.inputTokens = base.input + base.read + base.write;
    usage.cachedInputTokens = base.read;
    const toolCalls = [...blocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, b]) => b.kind === "tool")
      .map(([, b]) => ({ id: b.id, name: b.name, input: parseArgs(b.json) }));
    const stop = toolCalls.length ? "tool_use" : stopOf(stopReason);
    return { text, toolCalls, stop, rawStop: stopReason ?? "", usage };
  }
}

// OpenAI Chat Completions 线格式：用官方 openai 包，baseURL 指向厂商。
import OpenAI from "openai";
import type { ChatCompletionChunk, ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { parseArgs, type NeutralMessage, type StepCallbacks, type StepRequest, type StepResult, type StopKind, type ToolCall, type WireClient, type WireConfig } from "./neutral.js";

export function toOpenAIMessages(system: string, messages: NeutralMessage[]): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        // 有工具调用而没有文字时，有些厂商要求 content 为 null 而不是空串
        content: m.text || (m.toolCalls.length ? null : ""),
        ...(m.toolCalls.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      });
    } else {
      for (const r of m.results) out.push({ role: "tool", tool_call_id: r.id, content: r.isError ? `错误：${r.content}` : r.content });
    }
  }
  return out;
}

function toOpenAITools(req: StepRequest): ChatCompletionTool[] {
  return req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

function stopOf(reason: string | null | undefined): StopKind {
  if (reason === "stop") return "end";
  if (reason === "tool_calls" || reason === "function_call") return "tool_use";
  if (reason === "length") return "max_tokens";
  return reason ? "other" : "end";
}

export class OpenAIWire implements WireClient {
  private readonly client: OpenAI;

  constructor(cfg: WireConfig) {
    this.client = new OpenAI({
      apiKey: cfg.apiKey,
      baseURL: cfg.baseUrl,
      // 重试由工具循环自己做，好在界面上显示
      maxRetries: 0,
      timeout: 10 * 60_000,
      ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
    });
  }

  async step(req: StepRequest, cb: StepCallbacks): Promise<StepResult> {
    const stream = await this.client.chat.completions.create(
      {
        model: req.model,
        messages: toOpenAIMessages(req.system, req.messages),
        ...(req.tools.length ? { tools: toOpenAITools(req) } : {}),
        stream: true,
        stream_options: { include_usage: true },
        ...(req.maxOutputTokens ? { max_tokens: req.maxOutputTokens } : {}),
      },
      { signal: req.signal },
    );
    let text = "";
    let finish: string | null | undefined;
    const calls = new Map<number, { id: string; name: string; args: string }>();
    const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    for await (const chunk of stream as AsyncIterable<ChatCompletionChunk>) {
      if (chunk.usage) {
        // prompt_tokens 本来就含缓存命中的部分
        usage.inputTokens = chunk.usage.prompt_tokens ?? 0;
        usage.outputTokens = chunk.usage.completion_tokens ?? 0;
        usage.cachedInputTokens =
          chunk.usage.prompt_tokens_details?.cached_tokens ?? (chunk.usage as { prompt_cache_hit_tokens?: number }).prompt_cache_hit_tokens ?? 0;
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta as ChatCompletionChunk.Choice.Delta & { reasoning_content?: string | null; reasoning?: string | null };
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) cb.onReasoning?.(reasoning);
      if (delta.content) {
        text += delta.content;
        cb.onText(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? 0;
        const cur = calls.get(i) ?? { id: "", name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) {
          const first = !cur.name;
          cur.name += tc.function.name;
          if (first) cb.onToolStart?.(String(i), cur.name);
        }
        if (tc.function?.arguments) {
          cur.args += tc.function.arguments;
          cb.onToolArgs?.(String(i), tc.function.arguments);
        }
        calls.set(i, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, c]) => c.name)
      .map(([i, c]) => ({ id: c.id || `call_${Date.now()}_${i}`, name: c.name, input: parseArgs(c.args) }));
    // 有的厂商调用了工具却报 finish_reason=stop
    const stop = toolCalls.length ? "tool_use" : stopOf(finish);
    return { text, toolCalls, stop, rawStop: finish ?? "", usage };
  }
}

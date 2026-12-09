// 单测用的假厂商：本机 HTTP 服务，模拟 OpenAI Chat Completions 和 Anthropic Messages（含流式和工具调用）。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type Reply =
  | { text?: string; tools?: { name: string; args: Record<string, unknown> }[]; usage?: { input: number; output: number; cached?: number } }
  | { status: number; body?: unknown; headers?: Record<string, string> }
  /** 先吐一段文字然后一直挂着，直到客户端断开 */
  | { hang: string };

export interface Seen {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

export interface FakeLlmOptions {
  key: string;
  /** 哪些格式的 models 接口能用；none 表示厂商没实现 models */
  models: "openai" | "anthropic" | "both" | "none";
  /** models 接口挂在哪：/v1/models（默认）或 /models */
  modelsPath?: "/v1/models" | "/models";
  modelIds?: string[];
}

export class FakeLlm {
  private server: Server | undefined;
  port = 0;
  readonly seen: Seen[] = [];
  /** 每次聊天请求按顺序取一个；函数形式可以根据请求内容决定 */
  readonly script: (Reply | ((body: Record<string, unknown>) => Reply))[] = [];
  /** 挂着的请求断开了 */
  aborted = 0;

  constructor(readonly opts: FakeLlmOptions) {}

  get base(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get chats(): Seen[] {
    return this.seen.filter((s) => s.path.endsWith("/chat/completions") || s.path.endsWith("/messages"));
  }

  async listen(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", () => r()));
    const a = this.server.address();
    if (a && typeof a === "object") this.port = a.port;
  }

  async close(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const path = (req.url ?? "").split("?")[0]!;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    this.seen.push({ path, headers: req.headers, body });
    const bearer = req.headers.authorization === `Bearer ${this.opts.key}`;
    const xkey = req.headers["x-api-key"] === this.opts.key;
    const json = (status: number, b: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(b));
    };
    const ids = this.opts.modelIds ?? ["m-1", "m-2"];

    if (req.method === "GET" && path === (this.opts.modelsPath ?? "/v1/models")) {
      const m = this.opts.models;
      if (xkey && req.headers["anthropic-version"] && (m === "anthropic" || m === "both")) {
        return json(200, { data: ids.map((id) => ({ id, display_name: id.toUpperCase(), type: "model", created_at: "2026-01-01T00:00:00Z" })), has_more: false, first_id: ids[0], last_id: ids.at(-1) });
      }
      if (bearer && (m === "openai" || m === "both")) {
        return json(200, { object: "list", data: ids.map((id) => ({ id, object: "model", created: 0, owned_by: "fake", context_length: 32000 })) });
      }
      if (!bearer && !xkey) return json(401, { error: { message: "invalid key" } });
      return json(404, { error: { message: "not found" } });
    }

    const isOpenAI = req.method === "POST" && path.endsWith("/chat/completions");
    const isAnthropic = req.method === "POST" && path === "/v1/messages";
    if (!isOpenAI && !isAnthropic) return json(404, { error: { message: `no route ${path}` } });
    if (isOpenAI ? !bearer : !xkey) return json(401, { error: { message: `Incorrect API key provided: ${String(req.headers.authorization ?? req.headers["x-api-key"])}` } });

    const next = this.script.shift() ?? { text: "（脚本用完了）" };
    const reply = typeof next === "function" ? next(body) : next;
    if ("status" in reply) {
      res.writeHead(reply.status, { "content-type": "application/json", ...(reply.headers ?? {}) });
      res.end(JSON.stringify(reply.body ?? { error: { message: `status ${reply.status}` } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if ("hang" in reply) {
      res.on("close", () => this.aborted++);
      if (isOpenAI) this.oaChunk(res, { delta: { role: "assistant", content: reply.hang } });
      else {
        this.anEvent(res, "message_start", { type: "message_start", message: { id: "msg", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
        this.anEvent(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        this.anEvent(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply.hang } });
      }
      return; // 不结束：等客户端打断
    }
    if (isOpenAI) this.openaiStream(res, reply);
    else this.anthropicStream(res, reply);
  }

  private oaChunk(res: ServerResponse, choice: Record<string, unknown> | null, usage?: unknown): void {
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: choice ? [{ index: 0, finish_reason: null, ...choice }] : [], ...(usage ? { usage } : {}) })}\n\n`);
  }

  private openaiStream(res: ServerResponse, r: Extract<Reply, { text?: string }>): void {
    if (r.text) {
      // 分两段吐，测流式
      const half = Math.ceil(r.text.length / 2);
      this.oaChunk(res, { delta: { role: "assistant", content: r.text.slice(0, half) } });
      this.oaChunk(res, { delta: { content: r.text.slice(half) } });
    }
    (r.tools ?? []).forEach((t, i) => {
      const args = JSON.stringify(t.args);
      const cut = Math.floor(args.length / 2);
      this.oaChunk(res, { delta: { tool_calls: [{ index: i, id: `call_${this.seen.length}_${i}`, type: "function", function: { name: t.name, arguments: args.slice(0, cut) } }] } });
      this.oaChunk(res, { delta: { tool_calls: [{ index: i, function: { arguments: args.slice(cut) } }] } });
    });
    this.oaChunk(res, { delta: {}, finish_reason: r.tools?.length ? "tool_calls" : "stop" });
    const u = r.usage ?? { input: 100, output: 10, cached: 40 };
    this.oaChunk(res, null, { prompt_tokens: u.input, completion_tokens: u.output, total_tokens: u.input + u.output, prompt_tokens_details: { cached_tokens: u.cached ?? 0 } });
    res.write("data: [DONE]\n\n");
    res.end();
  }

  private anEvent(res: ServerResponse, type: string, data: unknown): void {
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private anthropicStream(res: ServerResponse, r: Extract<Reply, { text?: string }>): void {
    const u = r.usage ?? { input: 60, output: 10, cached: 30 };
    this.anEvent(res, "message_start", {
      type: "message_start",
      message: { id: "msg", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: u.input, output_tokens: 1, cache_read_input_tokens: u.cached ?? 0, cache_creation_input_tokens: 0 } },
    });
    let i = 0;
    if (r.text) {
      this.anEvent(res, "content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } });
      const half = Math.ceil(r.text.length / 2);
      this.anEvent(res, "content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: r.text.slice(0, half) } });
      this.anEvent(res, "content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text: r.text.slice(half) } });
      this.anEvent(res, "content_block_stop", { type: "content_block_stop", index: i });
      i++;
    }
    for (const t of r.tools ?? []) {
      this.anEvent(res, "content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: `toolu_${this.seen.length}_${i}`, name: t.name, input: {} } });
      const args = JSON.stringify(t.args);
      const cut = Math.floor(args.length / 2);
      this.anEvent(res, "content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: args.slice(0, cut) } });
      this.anEvent(res, "content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: args.slice(cut) } });
      this.anEvent(res, "content_block_stop", { type: "content_block_stop", index: i });
      i++;
    }
    this.anEvent(res, "message_delta", { type: "message_delta", delta: { stop_reason: r.tools?.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: u.output } });
    this.anEvent(res, "message_stop", { type: "message_stop" });
    res.end();
  }
}

/** 从请求体里找出最后一批工具结果（两种格式都认） */
export function lastToolResults(body: Record<string, unknown>): { content: string; isError: boolean }[] {
  const msgs = body.messages as Record<string, unknown>[];
  const out: { content: string; isError: boolean }[] = [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role === "tool") {
      out.unshift({ content: String(m.content), isError: String(m.content).startsWith("错误：") });
      continue;
    }
    if (m.role === "user" && Array.isArray(m.content)) {
      const blocks = (m.content as Record<string, unknown>[]).filter((b) => b.type === "tool_result");
      if (blocks.length) return blocks.map((b) => ({ content: String(b.content), isError: b.is_error === true }));
    }
    if (out.length) break;
    if (m.role !== "tool") break;
  }
  return out;
}

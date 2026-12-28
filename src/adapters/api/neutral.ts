// 两种线格式共用的中立表示：消息、工具、一次请求的结果。编解码器把它翻成各家的格式。

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  id: string;
  name: string;
  content: string;
  isError: boolean;
}

export type NeutralMessage =
  /** turnStart：一轮的开头（Hub 的唤醒提示），截断上下文时按轮丢 */
  | { role: "user"; text: string; turnStart?: boolean; specSpan?: { start: number; length: number }; taskSpan?:{start:number;length:number} }
  | { role: "assistant"; text: string; toolCalls: ToolCall[] }
  | { role: "tool"; results: ToolResult[] };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema（type: object） */
  parameters: Record<string, unknown>;
}

export interface StepUsage {
  /** 总输入，含缓存命中和写缓存 */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface StepRequest {
  model: string;
  system: string;
  messages: NeutralMessage[];
  tools: ToolSpec[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface StepCallbacks {
  onText(delta: string): void;
  /** 推理过程（DeepSeek 的 reasoning_content、Anthropic 的 thinking） */
  onReasoning?(delta: string): void;
  /** 开始写一个工具调用（key 在这一步里唯一）；用来边写边显示群消息 */
  onToolStart?(key: string, name: string): void;
  /** 工具参数的一段 JSON 片段 */
  onToolArgs?(key: string, chunk: string): void;
}

export type StopKind = "end" | "tool_use" | "max_tokens" | "other";

export interface StepResult {
  text: string;
  toolCalls: ToolCall[];
  stop: StopKind;
  rawStop: string;
  usage: StepUsage;
}

/** 一种线格式的客户端 */
export interface WireClient {
  step(req: StepRequest, cb: StepCallbacks): Promise<StepResult>;
}

export interface WireConfig {
  baseUrl: string;
  apiKey: string;
  /** 单测注入 */
  fetch?: typeof fetch;
}

/** 工具参数解析失败时交给执行器的占位：执行器会回一个错误让模型重来 */
export const BAD_ARGS = "__aiwg_bad_json__";

export function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { [BAD_ARGS]: raw };
  } catch {
    return { [BAD_ARGS]: raw };
  }
}

/** 只引用本轮仍完整存在的完全相同的 SPEC。范围由 Hub 提供，绝不解析用户输入里的标题。 */
export function compactSpecs(history: NeutralMessage[]): NeutralMessage[] {
  const projected=compactTaskCards(history);
  return compactSpecViews(projected);
}

// Only compare trusted builder offsets. The current card and saved history stay intact.
function compactTaskCards(history:NeutralMessage[]):NeutralMessage[]{
  const index=history.findLastIndex(m=>m.role==="user" && !!m.turnStart);
  const latest=history[index];
  if(latest?.role!=="user" || !latest.taskSpan)return history;
  const {start,length}=latest.taskSpan;
  if(length<160 || start<0 || start+length>latest.text.length)return history;
  const block=latest.text.slice(start,start+length);
  if(!block.startsWith("[任务] 你负责的任务\n"))return history;
  return history.map((m,i)=>{
    if(i>=index || m.role!=="user" || !m.turnStart || m.taskSpan?.length!==length)return m;
    const offset=m.taskSpan.start;
    if(offset<0 || (m.specSpan && offset<m.specSpan.start+m.specSpan.length) || m.text.slice(offset,offset+length)!==block)return m;
    return {...m,taskSpan:undefined,text:m.text.slice(0,offset)+"[任务] 与本次唤醒的完整任务卡逐字相同。"+m.text.slice(offset+length)};
  });
}

function compactSpecViews(history: NeutralMessage[]): NeutralMessage[] {
  const index = history.findLastIndex((m) => m.role === "user" && !!m.turnStart);
  const current = history[index];
  if (current?.role !== "user" || !current.specSpan) return history;
  const { start, length } = current.specSpan;
  if (length < 128 || start < 0 || start + length > current.text.length) return history;
  const spec = current.text.slice(start, start + length);
  return history.map((m, i) => {
    if (i >= index || m.role !== "user" || !m.turnStart || m.specSpan?.length !== length) return m;
    const offset = m.specSpan.start;
    if (offset < 0 || m.text.slice(offset, offset + length) !== spec) return m;
    return { role: "user", turnStart: true, text: m.text.slice(0, offset) +
      "（此版本与最后一次唤醒的 SPEC.md 全文逐字相同，见该轮。）" + m.text.slice(offset + length) };
  });
}

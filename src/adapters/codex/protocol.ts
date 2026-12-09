// codex app-server 协议里本适配器用到的那一小部分类型。
//
// 真正的来源是 vendor/codex-protocol/（codex-cli 0.172.0 `codex app-server generate-ts` 生成），
// 但那些文件用的是无扩展名的相对 import，在本仓库 NodeNext 解析下 tsc 会报 TS2835，没法直接 import。
// 所以这里手抄需要的字段，每个类型后面注明对应的 vendor 文件，升级 codex 时对照着改。

export type RequestId = string | number; // RequestId.ts

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access"; // v2/SandboxMode.ts
export type AskForApproval = "untrusted" | "on-request" | "never"; // v2/AskForApproval.ts（省略 granular）

/** v2/ThreadStartParams.ts / v2/ThreadResumeParams.ts 的公共子集 */
export interface ThreadOverrides {
  model?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  config?: Record<string, unknown> | null;
  developerInstructions?: string | null;
}

export interface Thread {
  id: string;
  model: string | null;
  reasoningEffort: string | null;
  path: string | null;
  cwd: string;
  turns: Turn[];
} // v2/Thread.ts（子集）

export interface ThreadStartResponse {
  thread: Thread;
  model: string;
  reasoningEffort: string | null;
} // v2/ThreadStartResponse.ts / v2/ThreadResumeResponse.ts（子集）

export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress"; // v2/TurnStatus.ts

export interface TurnError {
  message: string;
  additionalDetails: string | null;
} // v2/TurnError.ts（子集）

export interface Turn {
  id: string;
  status: TurnStatus;
  error: TurnError | null;
  items: ThreadItem[];
} // v2/Turn.ts（子集）

export type UserInput = { type: "text"; text: string; text_elements: unknown[] }; // v2/UserInput.ts（只用 text）

export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  effort?: string | null;
  model?: string | null;
} // v2/TurnStartParams.ts（子集）

/** v2/ThreadItem.ts 里本适配器关心的几种 item */
export type ThreadItem =
  | { type: "agentMessage"; id: string; text: string }
  | { type: "reasoning"; id: string; summary: string[]; content: string[] }
  | { type: "plan"; id: string; text: string }
  | {
      type: "commandExecution";
      id: string;
      command: string;
      cwd: string;
      status: "inProgress" | "completed" | "failed" | "declined";
      aggregatedOutput: string | null;
      exitCode: number | null;
    }
  | {
      type: "fileChange";
      id: string;
      changes: { path: string; kind: unknown; diff: string }[];
      status: "inProgress" | "completed" | "failed" | "declined";
    }
  | {
      type: "mcpToolCall";
      id: string;
      server: string;
      tool: string;
      status: "inProgress" | "completed" | "failed";
      arguments: unknown;
      result: { content: unknown[]; structuredContent: unknown } | null;
      error: { message: string } | null;
    }
  | {
      type: "dynamicToolCall";
      id: string;
      tool: string;
      arguments: unknown;
      status: string;
      success: boolean | null;
    }
  | { type: "webSearch"; id: string; query?: string }
  | { type: "userMessage"; id: string }
  | { type: string; id: string };

export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
} // v2/TokenUsageBreakdown.ts

/** v2/Model.ts（子集） */
export interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[];
  defaultReasoningEffort: string;
  inputModalities: string[];
}

export interface ModelListResponse {
  data: CodexModel[];
  nextCursor: string | null;
} // v2/ModelListResponse.ts

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { RequestId } from "./protocol.js";

/**
 * codex app-server 的 JSON-RPC 连接：stdio 上一行一个 JSON（UTF-8），消息里不带 "jsonrpc" 字段。
 * 三种入站消息：对我们请求的响应（id + result/error）、通知（method 无 id）、服务端发起的请求（method + id）。
 */
export class CodexRpc {
  private nextId = 1;
  private pending = new Map<RequestId, { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string }>();
  private stderrTail: string[] = [];
  private closedError: Error | undefined;

  onNotification: (method: string, params: any) => void = () => {};
  onServerRequest: (id: RequestId, method: string, params: any) => void = () => {};
  onClose: (err: Error) => void = () => {};
  onStderr: (line: string) => void = () => {};

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.setDefaultEncoding("utf8");
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => this.handleLine(line));
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", (raw) => {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
      this.stderrTail.push(line);
      if (this.stderrTail.length > 30) this.stderrTail.shift();
      this.onStderr(line);
    });
    child.stdin.on("error", () => {}); // 子进程退出后写 stdin 会 EPIPE，由 exit 处理
    child.on("error", (e) => this.close(new Error(`codex app-server 启动失败：${e.message}`)));
    child.on("exit", (code, signal) => {
      const tail = this.stderrTail.filter((l) => /error|fatal|panic/i.test(l)).slice(-3).join(" | ");
      this.close(new Error(`codex app-server 已退出（code=${code}, signal=${signal}）${tail ? `：${tail}` : ""}`));
    });
  }

  get closed(): boolean {
    return this.closedError !== undefined;
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params });
  }

  respond(id: RequestId, result: unknown): void {
    this.send({ id, result });
  }

  respondError(id: RequestId, code: number, message: string): void {
    this.send({ id, error: { code, message } });
  }

  private send(msg: unknown): void {
    if (this.closedError || !this.child.stdin.writable) return;
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      this.onStderr(`[stdout 非 JSON] ${line.slice(0, 200)}`);
      return;
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    if (hasId && typeof msg.method === "string") {
      this.onServerRequest(msg.id, msg.method, msg.params);
    } else if (hasId) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method} 失败：${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
    } else if (typeof msg.method === "string") {
      this.onNotification(msg.method, msg.params);
    }
  }

  private close(err: Error): void {
    if (this.closedError) return;
    this.closedError = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.onClose(err);
  }
}

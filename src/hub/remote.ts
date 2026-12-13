// 手机远程审批：在局域网里开一个小网页，手机扫码打开，能批准 / 拒绝审批、确认 / 撤回派活提议、急停。
// 安全边界：默认关；只接受局域网（私有地址）来的请求；URL 里带随机令牌，接口用请求头带令牌（不响应跨域）；
// 认错令牌太多次会暂时锁住这个来源；到时间自动关；合并代码、采纳结论这类要细看的不开放。
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import type { InboxItem } from "../shared/types.js";
import { tr } from "../shared/i18n.js";
import { mobilePage } from "./remote-page.js";

export interface RemoteItem extends InboxItem {
  groupId: string;
  groupName: string;
  topicName: string;
  memberName: string | null;
}

export interface RemoteGroup {
  id: string;
  name: string;
  frozen: boolean;
  running: number;
}

export interface RemoteBackend {
  items(): Promise<RemoteItem[]>;
  groups(): RemoteGroup[];
  decideApproval(eventId: number, decision: "allow" | "deny"): Promise<void>;
  confirmTask(taskId: string, accept: boolean): Promise<void>;
  emergencyStop(groupId: string): Promise<void>;
  /** 在群里留一条「（手机）…」记录 */
  log(groupId: string, text: string): void;
}

export type RemoteAction = { key: string; action: "allow" | "deny" | "confirm" | "reject" } | { groupId: string; action: "stop" };

/** 每个来源最多认错几次令牌，之后锁多久 */
const MAX_FAILS = 8;
const LOCK_MS = 10 * 60_000;
const MAX_BODY = 16 * 1024;

export function isPrivateAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/i, "").toLowerCase();
  if (a === "::1" || a.startsWith("127.")) return true;
  if (a.startsWith("10.") || a.startsWith("192.168.") || a.startsWith("169.254.")) return true;
  const m = /^172\.(\d+)\./.exec(a);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  // IPv6 本地链路 fe80::/10 和唯一本地地址 fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(a) || /^f[cd][0-9a-f]{2}:/.test(a)) return true;
  return false;
}

/** 本机的局域网 IPv4 地址，192.168 的排前面 */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const n of list ?? []) if (n.family === "IPv4" && !n.internal && isPrivateAddress(n.address)) out.push(n.address);
  }
  const rank = (a: string) => (a.startsWith("192.168.") ? 0 : a.startsWith("10.") ? 1 : 2);
  return [...new Set(out)].sort((a, b) => rank(a) - rank(b));
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class RemoteServer {
  private http: Server | undefined;
  private token = "";
  private fails = new Map<string, { n: number; until: number }>();
  private timer: NodeJS.Timeout | undefined;
  port = 0;
  expiresAt = 0;

  constructor(
    private readonly backend: RemoteBackend,
    private readonly onExpire: () => void = () => undefined,
  ) {}

  get running(): boolean {
    return !!this.http;
  }

  /** 开：换新令牌，监听所有网卡（只放行局域网地址）；hours 后自动关 */
  async start(hours: number, port = 0, host = "0.0.0.0"): Promise<void> {
    await this.stop();
    this.token = randomBytes(24).toString("base64url");
    this.fails.clear();
    const http = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(port, host, () => resolve());
    });
    this.http = http;
    const addr = http.address();
    this.port = typeof addr === "object" && addr ? addr.port : port;
    this.expiresAt = Date.now() + hours * 3600_000;
    this.timer = setTimeout(() => {
      void this.stop().then(() => this.onExpire());
    }, hours * 3600_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const http = this.http;
    this.http = undefined;
    this.token = "";
    this.expiresAt = 0;
    if (http) {
      http.closeAllConnections?.();
      await new Promise<void>((r) => http.close(() => r()));
    }
  }

  /** 换令牌：旧链接立刻失效 */
  rotate(): void {
    if (this.http) this.token = randomBytes(24).toString("base64url");
  }

  urls(): string[] {
    if (!this.http) return [];
    return lanAddresses().map((ip) => `http://${ip}:${this.port}/m/${this.token}`);
  }

  /** 测试用 */
  urlFor(host: string): string {
    return `http://${host}:${this.port}/m/${this.token}`;
  }

  private locked(ip: string): boolean {
    const f = this.fails.get(ip);
    return !!f && f.until > Date.now();
  }

  private fail(ip: string): void {
    const f = this.fails.get(ip) ?? { n: 0, until: 0 };
    f.n++;
    if (f.n >= MAX_FAILS) {
      f.until = Date.now() + LOCK_MS;
      f.n = 0;
    }
    this.fails.set(ip, f);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = req.socket.remoteAddress ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (!isPrivateAddress(ip)) return send(res, 403, { error: tr("只接受局域网里的设备", "Only devices on the local network are accepted") });
    if (this.locked(ip)) return send(res, 429, { error: tr("认错次数太多，稍后再试", "Too many failed attempts. Try again later.") });
    const url = new URL(req.url ?? "/", "http://x");
    try {
      // 页面：/m/<令牌>
      const page = /^\/m\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
      if (req.method === "GET" && page) {
        if (!sameToken(page[1]!, this.token)) {
          this.fail(ip);
          return send(res, 404, { error: tr("链接已失效：在电脑上重新扫码", "This link has expired. Scan the code again on the computer.") });
        }
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        res.end(mobilePage());
        return;
      }
      if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: tr("没有这个页面", "Page not found") });
      const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
      if (!sameToken(auth, this.token)) {
        this.fail(ip);
        return send(res, 401, { error: tr("链接已失效：在电脑上重新扫码", "This link has expired. Scan the code again on the computer.") });
      }
      if (req.method === "GET" && url.pathname === "/api/inbox") {
        return send(res, 200, { items: await this.backend.items(), groups: this.backend.groups(), expiresAt: this.expiresAt });
      }
      if (req.method === "POST" && url.pathname === "/api/act") {
        const body = (await readJson(req)) as RemoteAction;
        await this.act(body);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: tr("没有这个接口", "Unknown endpoint") });
    } catch (e) {
      return send(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async act(a: RemoteAction): Promise<void> {
    if (a.action === "stop") {
      const g = this.backend.groups().find((x) => x.id === a.groupId);
      if (!g) throw new Error(tr("群不存在", "Group not found"));
      await this.backend.emergencyStop(g.id);
      this.backend.log(g.id, tr("（手机）急停了本群", "(Phone) Emergency-stopped this group"));
      return;
    }
    const item = (await this.backend.items()).find((x) => x.key === a.key);
    if (!item) throw new Error(tr("这件事已经处理过了", "This has already been handled"));
    if (item.kind === "approval" && (a.action === "allow" || a.action === "deny")) {
      await this.backend.decideApproval(item.eventId!, a.action);
      this.backend.log(
        item.groupId,
        tr(
          `（手机）${a.action === "allow" ? "批准" : "拒绝"}了${item.memberName ? ` ${item.memberName} 的` : ""}请求：${item.title}`,
          `(Phone) ${a.action === "allow" ? "Approved" : "Denied"} ${item.memberName ? `${item.memberName}'s ` : "a "}request: ${item.title}`,
        ),
      );
      return;
    }
    if (item.kind === "task" && (a.action === "confirm" || a.action === "reject")) {
      await this.backend.confirmTask(item.taskId!, a.action === "confirm");
      this.backend.log(
        item.groupId,
        tr(`（手机）${a.action === "confirm" ? "确认派出" : "撤回"}了 ${item.title}`, `(Phone) ${a.action === "confirm" ? "Assigned" : "Withdrew"} ${item.title}`),
      );
      return;
    }
    throw new Error(tr("手机上不能做这个操作，请到电脑上处理", "This can't be done from the phone. Handle it on the computer."));
  }
}

function send(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new Error(tr("只接受 JSON", "Only JSON is accepted"));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new Error(tr("请求太大", "Request too large"));
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

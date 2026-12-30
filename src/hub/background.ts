import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  statSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { workerSource } from "./job-worker.js";
import type { BackgroundJob as Job, BackgroundInput } from "../shared/types.js";
import type { Store } from "./store.js";
import { markerParts, markerReady } from "./marker.js";

const key = "backgroundJobs.v1";
export class Background {
  private rows: Job[];
  private busy = false;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private held = new Set<string>();
  private missing = new Map<string, number>();
  constructor(
    private store: Store,
    private dir: string,
    private finish: (job: Job) => void,
    private notify: (batch: Job[], done: () => void) => boolean,
  ) {
    this.rows = store.getSetting<Job[]>(key) ?? [];
  }
  start() {
    this.timer = setInterval(() => void this.tick().catch(() => {}), 1500);
    this.timer.unref();
  }
  close() {
    this.stopped = true;
    clearInterval(this.timer);
  }
  list(groupId: string) {
    return this.rows
      .filter((j) => j.groupId === groupId)
      .map((j) => ({ ...j }));
  }
  get active() {
    return this.rows.some(
      (j) => !j.ended && (!j.watch || j.deadline <= Date.now() + 90000),
    );
  }
  private save() {
    if (this.stopped) return;
    let history = 0;
    this.rows = this.rows.filter(
      (j) => !j.ended || !j.notified || ++history <= 200,
    );
    this.store.setSetting(key, this.rows);
  }
  private folder(j: Job) {
    return join(this.dir, j.id);
  }
  private add(j: Job) {
    if (
      this.stopped ||
      this.rows.filter((x) => x.groupId === j.groupId && !x.ended).length >= 16
    )
      throw Error("后台任务已达上限或正在退出");
    this.rows.unshift(j);
    this.save();
  }
  private finishOnce(
    j: Job,
    status: Job["status"],
    code?: number | null,
    logBytes?: number,
  ) {
    if (j.ended || this.stopped) return;
    Object.assign(j, { status, code, logBytes, ended: Date.now() });
    j.notified = !j.memberId || status === "cancelled";
    this.save();
    this.finish(j);
  }
  launch(groupId: string, root: string, input: BackgroundInput, internalNode=false) {
    const { topicId, memberId, title, note, exe, args, minutes } = input;
    if (
      !isAbsolute(exe) ||
      !statSync(exe).isFile() ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 10080
    )
      throw Error("可执行文件或时限不正确");
    const started = Date.now();
    if (
      this.rows.some(
        (x) =>
          !x.watch &&
          !x.ended &&
          x.groupId === groupId &&
          x.title === title &&
          x.topicId === topicId,
      )
    )
      throw Error("同名任务仍在运行，请先核对");
    const j: Job = {
      id: randomUUID(),
      groupId,
      topicId,
      memberId,
      title,
      note,
      started,
      deadline: started + minutes * 60000,
      status: "running",
    };
    const cwd = this.folder(j);
    mkdirSync(cwd, { recursive: true });
    this.add(j);
    try {
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
      const worker = spawn(process.execPath, ["-e", workerSource], {
        cwd,
        env,
        stdio: ["pipe", "ignore", "ignore"],
        detached: true,
        windowsHide: true,
      });
      worker.on("error", () => this.finishOnce(j, "failed", null));
      worker.stdin.on("error", () => {});
      worker.stdin.end(
        JSON.stringify({ exe, args, cwd: root, deadline: j.deadline, internalNode }),
      );
      worker.unref();
      return j.id;
    } catch (e) {
      this.finishOnce(j, "failed", null);
      throw e;
    }
  }
  async watch(
    groupId: string,
    topicId: string,
    memberId: string,
    root: string,
    files: string[],
    failure: string | undefined,
    minutes: number,
    note: string,
    current: () => boolean,
  ) {
    const watch = [...new Set(files)];
    if (
      !watch.length ||
      watch.length > 8 ||
      !Number.isFinite(minutes) ||
      minutes < 1 ||
      minutes > 720
    )
      throw Error("1–8 个完成标记，时限 1–720 分钟");
    const paths = failure ? [...watch, failure] : watch;
    if (
      new Set(paths.map((p) => p.replaceAll("\\", "/").toLowerCase())).size !==
      paths.length
    )
      throw Error("请使用不同的标记路径");
    for (const path of paths) {
      markerParts(path);
      if (await markerReady(root, path))
        throw Error("标记已存在，请使用本次专属的新路径：" + path);
    }
    if (!current()) throw Error("当前话题不可用");
    const same = this.rows.find(
      (j) =>
        !j.ended &&
        j.memberId === memberId &&
        j.topicId === topicId &&
        JSON.stringify(j.watch) === JSON.stringify(watch) &&
        j.failFile === failure,
    );
    if (same) return same.id;
    const started = Date.now();
    const j: Job = {
      id: randomUUID(),
      groupId,
      memberId,
      topicId,
      title: watch.join(", ").slice(0, 100),
      started,
      deadline: started + Math.round(minutes * 60000),
      status: "running",
      watch,
      failFile: failure,
      note,
    };
    this.add(j);
    return j.id;
  }
  cancel(groupId: string, id?: string) {
    for (const j of this.rows) {
      if (j.groupId !== groupId || (id && j.id !== id)) continue;
      if (j.ended) {
        j.notified = true;
        continue;
      }
      if (j.watch) this.finishOnce(j, "cancelled");
      else {
        try {
          writeFileSync(join(this.folder(j), "cancel"), "stop");
          j.status = "stopping";
        } catch {
          this.finishOnce(j, "unknown");
        }
      }
    }
    this.save();
  }
  log(groupId: string, id: string) {
    const j = this.rows.find((x) => x.id === id && x.groupId === groupId);
    if (!j || j.watch) return "";
    const file = join(this.folder(j), "output.log");
    if (!existsSync(file)) return "";
    const size = statSync(file).size;
    const bytes = Buffer.alloc(Math.min(12000, size)),
      fd = openSync(file, "r");
    try {
      const n = readSync(fd, bytes, 0, bytes.length, size - bytes.length);
      return bytes.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  }
  private async poll(j: Job) {
    if (j.watch) {
      const group = this.store.getGroup(j.groupId);
      if (!group || group.status !== "active" || group.frozen) return;
      const marked = await Promise.all(
        j.watch.map((f) => markerReady(group.rootDir, f)),
      );
      const failed =
        j.failFile && (await markerReady(group.rootDir, j.failFile));
      if (failed) this.finishOnce(j, "failed");
      else if (marked.every(Boolean)) this.finishOnce(j, "marked");
      else if (Date.now() >= j.deadline) this.finishOnce(j, "timeout");
    } else {
      const dir = this.folder(j),
        file = join(dir, "result.json");
      if (existsSync(file)) {
        const r = JSON.parse(readFileSync(file, "utf8"));
        if (["failed", "cancelled", "timeout", "success"].includes(r.status))
          this.finishOnce(
            j,
            r.status,
            typeof r.code === "number" ? r.code : null,
            r.logBytes,
          );
        return;
      }
      const beat = join(dir, "alive");
      if (
        Date.now() - (existsSync(beat) ? statSync(beat).mtimeMs : j.started) >
        90000
      ) {
        // Give workers a chance to resume after the OS wakes up.
        const since = this.missing.get(j.id) ?? Date.now();
        this.missing.set(j.id, since);
        if (Date.now() - since > 12000) this.finishOnce(j, "unknown");
      } else this.missing.delete(j.id);
    }
  }
  async tick() {
    if (
      this.stopped ||
      this.busy ||
      !this.rows.some((j) => !j.ended || !j.notified)
    )
      return;
    this.busy = true;
    try {
      for (const j of [...this.rows])
        if (!j.ended)
          await this.poll(j).catch(() => {
            if (Date.now() > j.deadline) this.finishOnce(j, "unknown");
          });
      if (this.stopped) return;
      const pending = this.rows
        .filter((j) => j.ended && !j.notified && !this.held.has(j.id))
        .reverse();
      while (pending.length) {
        const first = pending.shift()!;
        const batch = [first];
        for (let i = pending.length - 1; i >= 0; i--) {
          const j = pending[i]!;
          if (
            j.memberId === first.memberId &&
            j.groupId === first.groupId &&
            j.topicId === first.topicId
          )
            batch.push(...pending.splice(i, 1));
        }
        if (Date.now() - Math.max(...batch.map((j) => j.ended!)) < 2500)
          continue;
        for (const j of batch) this.held.add(j.id);
        const done = () => {
          for (const j of batch) {
            this.held.delete(j.id);
            j.notified = true;
          }
          this.save();
        };
        let accepted = false;
        try {
          accepted = this.notify(batch, done);
        } finally {
          if (!accepted) for (const j of batch) this.held.delete(j.id);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}

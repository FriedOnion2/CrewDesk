import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { access, constants, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { InstallState } from "../shared/types.js";
import { tr } from "../shared/i18n.js";
import { downloadPackage, IdleWindow, resolvePackage } from "./update-download.js";
import { prepareHelper } from "./update-helper.js";

interface InstallerOptions {
  current: string;
  data: string;
  packaged: boolean;
  notify: (state: InstallState) => void;
  blocker: () => string | undefined;
  quit: () => void;
}

export class Installer {
  state: InstallState = { phase: "idle" };
  private active?: AbortController;
  private commitFile?: string;
  private idle = new IdleWindow();
  constructor(private opts: InstallerOptions) {
    const error = join(opts.data, "update-error.txt");
    if (existsSync(error)) {
      this.state = {
        phase: "error",
        version: opts.current,
        message: tr("上次更新失败，请重新检查或手动安装。", "Previous update failed. Check again or install manually."),
      };
      try {
        unlinkSync(error);
      } catch {
        /* read-only */
      }
    }
  }
  private publish(state: InstallState) {
    this.state = state;
    this.opts.notify(state);
  }
  activity() {
    if (this.active) this.idle.remaining(true);
  }
  cancel() {
    if (this.commitFile) return;
    this.active?.abort();
    this.active = undefined;
    this.publish({ phase: "idle" });
  }
  afterClose() {
    if (this.commitFile) writeFileSync(this.commitFile, "ok", { flag: "wx" });
  }
  start(version: string) {
    if (this.active || typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return;
    const ctl = (this.active = new AbortController());
    this.publish({ phase: "downloading", version, percent: 0 });
    void this.run(version, ctl.signal).catch((err) => {
      if (ctl.signal.aborted) return;
      this.active = undefined;
      this.publish({ phase: "error", version, message: err instanceof Error ? err.message : String(err) });
    });
  }
  private async run(version: string, signal: AbortSignal) {
    if (!this.opts.packaged || process.platform !== "win32" || process.arch !== "x64")
      throw Error(tr("仅支持 Windows x64 正式应用。", "Requires the Windows x64 desktop app."));
    const portable = process.env.PORTABLE_EXECUTABLE_FILE;
    const target = portable || process.execPath;
    const root = dirname(target);
    const kind = portable ? "portable" : existsSync(join(root, "Uninstall 群匠.exe")) ? "setup" : "unpacked";
    await access(root, constants.W_OK);
    const info = await resolvePackage(version, this.opts.current, kind, signal);
    signal.throwIfAborted();
    const work = await mkdtemp(join(tmpdir(), "crewdesk-update-"));
    let helper: ReturnType<typeof prepareHelper> | undefined;
    try {
      signal.throwIfAborted();
      const file = join(work, info.name);
      await downloadPackage(info, file, signal, (percent) => {
        if (!signal.aborted) this.publish({ phase: "downloading", version, percent });
      });
      signal.throwIfAborted();
      this.publish({ phase: "waiting", version, message: tr("正在校验并准备安装…", "Verifying and preparing…") });
      helper = prepareHelper({ kind, target, version, file, digest: info.sha256, data: this.opts.data, work });
      let failure: Error | undefined;
      helper.on("error", (e) => {
        failure = e;
      });
      const deadline = Date.now() + 180000;
      this.idle = new IdleWindow();
      while (true) {
        await sleep(1000, undefined, { signal });
        const ready = existsSync(join(work, "ready"));
        if (failure) throw failure;
        if (helper.exitCode !== null || helper.signalCode || (!ready && Date.now() > deadline)) {
          const log = join(work, "failure");
          throw Error(existsSync(log) ? readFileSync(log, "utf8") : tr("更新程序启动失败", "Updater could not start"));
        }
        if (!ready) continue;
        const blocker = this.opts.blocker();
        const seconds = this.idle.remaining(!!blocker);
        if (!blocker && !seconds) {
          this.commitFile = join(work, "commit");
          helper.unref();
          this.publish({ phase: "installing", version, message: tr("正在安全退出并更新…", "Closing and updating…") });
          this.opts.quit();
          return;
        }
        const message = blocker ?? tr(`空闲中，${seconds} 秒后重启更新`, `Idle. Restarting in ${seconds}s`);
        if (this.state.phase !== "waiting" || this.state.message !== message)
          this.publish({ phase: "waiting", version, message });
      }
    } finally {
      if (!this.commitFile || dirname(this.commitFile) !== work) {
        helper?.kill();
        await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      }
    }
  }
}

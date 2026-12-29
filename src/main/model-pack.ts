import { startTriage,type Findings } from "./local-triage.js";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, rename, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { bundledBge } from "../hub/bge-worker.js";
import { localEmbedder } from "../hub/memory-search.js";
import { tr } from "../shared/i18n.js";
import { downloadPackage, type PackageInfo } from "./update-download.js";

const base = "https://github.com/FriedOnion2/CrewDesk/releases/download/bge-m3-v1/";
export const weights: PackageInfo = {
  name: "bge-m3.gguf",
  url: base + "bge-m3.gguf",
  size: 1157671200,
  sha256: "daec91ffb5dd0c27411bd71f29932917c49cf529a641d0168496c3a501e3062c",
};
export const engine: PackageInfo = {
  name: "bge-runtime-win-x64.zip",
  url: base + "bge-runtime-win-x64.zip",
  size: 91820383,
  sha256: "42291a71f8a980c15ba9c19d550154e76829ad0fbbee71dfc7ea96e89367bac0",
};

async function verified(file: string, asset: PackageInfo) {
  if ((await stat(file).catch(() => undefined))?.size !== asset.size) return false;
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex") === asset.sha256;
}

export class ModelPack {
  private readonly qwen:string;
  private triage?:ReturnType<typeof startTriage>;
  async prioritize(facts:Findings){
    if(this.closed||!this.installed||!existsSync(this.qwen))return;
    try{
      this.triage??=(async()=>{
        await (this.local??=this.open().catch(e=>{this.local=undefined;throw e}));
        if(!this.temp||this.closed||!await verified(this.qwen,{name:"qwen2.5:3b",url:"",size:1929903008,sha256:"5ee4f07cdb9beadbbb293e85803c569b01bd37ed059d2715faa7bb405f31caa6"}))throw Error("Qwen unavailable");
        if(this.closed)throw Error("closed");
        return startTriage(join(this.temp,"bge-runtime"),this.qwen);
      })();
      return await (await this.triage).infer(facts);
    }catch{return undefined}
  }
  private dir: string;
  private blob: string;
  private legacy: ReturnType<typeof bundledBge>;
  private local?: Promise<NonNullable<ReturnType<typeof bundledBge>>>;
  private temp?: string;
  private closed = false;
  private job?: AbortController;
  private online = false;
  private message = "";
  private percent = 0;
  constructor(
    data: string,
    resources?: string,
    models = process.env.OLLAMA_MODELS || join(homedir(), ".ollama", "models"),
  ) {
    this.qwen=join(models,"blobs","sha256-5ee4f07cdb9beadbbb293e85803c569b01bd37ed059d2715faa7bb405f31caa6");
    this.dir = join(data, "models", "bge-m3-v1");
    this.blob = join(models, "blobs", "sha256-" + weights.sha256);
    this.legacy = resources ? bundledBge(resources) : undefined;
  }
  private get zip() {
    return join(this.dir, engine.name);
  }
  private get model() {
    return join(this.dir, weights.name);
  }
  get installed() {
    return existsSync(this.zip) && (existsSync(this.model) || existsSync(this.blob));
  }
  get busy() {
    return !!this.job;
  }
  state() {
    return {
      busy: this.busy,
      percent: this.percent,
      message: this.message,
      online: this.online,
      engine: this.installed ? "pack" : this.legacy ? "bundled" : "ollama",
      reuse: existsSync(this.blob) || existsSync(this.model),
    };
  }
  get runtime() {
    if (!this.installed) return this.legacy;
    return {
      key: "m3-v1-" + weights.sha256,
      infer: async (texts: string[]) => {
        const worker = await (this.local ??= this.open().catch((e) => {
          this.local = undefined;
          throw e;
        }));
        return worker.infer(texts);
      },
      close: () => this.close(),
    };
  }
  private async open() {
    const model = (await verified(this.model, weights))
      ? this.model
      : (await verified(this.blob, weights))
        ? this.blob
        : undefined;
    if (!model || !(await verified(this.zip, engine)))
      throw Error(tr("模型包校验失败，请重新安装", "Model verification failed. Reinstall the pack."));
    // Never run arbitrary files from the model directory. Extract the pinned runtime in a fresh folder.
    const temp = await mkdtemp(join(tmpdir(), "crew-m3-"));
    try {
      await promisify(execFile)(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xf", this.zip, "-C", temp], {
        windowsHide: true,
        timeout: 120000,
      });
      const worker = bundledBge(temp, model);
      if (!worker || this.closed) throw Error("Runtime unavailable");
      this.temp = temp;
      return worker;
    } catch (e) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }
  private async ensure(file: string, asset: PackageInfo, signal: AbortSignal) {
    if (await verified(file, asset)) return;
    const staging = await mkdtemp(join(this.dir, "partial-"));
    try {
      const next = join(staging, asset.name);
      this.message =
        asset === weights ? tr("下载模型", "Downloading model") : tr("下载本地引擎", "Downloading runtime");
      this.percent = 0;
      await downloadPackage(asset, next, signal, (n) => {
        this.percent = n;
      });
      signal.throwIfAborted();
      await rename(next, file);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  cancel() {
    this.job?.abort();
  }
  async run(install: boolean) {
    if (this.job || this.closed) return;
    const ctl = (this.job = new AbortController());
    this.online = false;
    this.percent = 0;
    this.message = tr("正在核对本地文件", "Checking local files");
    try {
      if (install) {
        if (process.platform !== "win32" || process.arch !== "x64") throw Error("Windows x64 only");
        await mkdir(this.dir, { recursive: true });
        if (!(await verified(this.blob, weights))) await this.ensure(this.model, weights, ctl.signal);
        ctl.signal.throwIfAborted();
        await this.ensure(this.zip, engine, ctl.signal);
      }
      ctl.signal.throwIfAborted();
      this.message = tr("正在测试语义匹配", "Testing semantic matching");
      const embed = localEmbedder(process.env.AIWG_BGE_PORT ?? "11434", undefined, undefined, this.runtime?.infer);
      if (!embed) throw Error("Invalid port");
      const vectors = await embed(["如何压缩照片", "减小图片文件尺寸", "金融市场行情"]);
      const sim = (b: number[]) =>
        vectors[0]!.reduce((n, v, i) => n + v * b[i]!, 0) / (Math.hypot(...vectors[0]!) * Math.hypot(...b));
      if (vectors[0]?.length !== 1024 || !(sim(vectors[1]!) > sim(vectors[2]!))) throw Error("BGE-M3 self-test failed");
      ctl.signal.throwIfAborted();
      this.online = true;
      this.message = tr("自检通过 · 1024 维", "Verified · 1024 dimensions");
    } catch (e) {
      this.message = ctl.signal.aborted
        ? tr("已取消", "Cancelled")
        : tr("自检或安装失败，仍可用关键词检索。", "Setup or test failed. Keyword search remains available. ") +
          (e instanceof Error ? e.message : String(e));
    } finally {
      this.job = undefined;
      this.percent = 0;
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancel();
    void this.triage?.then(x=>x.close()).catch(()=>undefined);
    this.legacy?.close();
    void this.local
      ?.then((w) => {
        w.close();
        if (this.temp) return rm(this.temp, { recursive: true, force: true, maxRetries: 4 });
      })
      .catch(() => undefined);
  }
}

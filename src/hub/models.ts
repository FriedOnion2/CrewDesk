import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Effort, ModelInfo, ProviderAdapter } from "../core/types.js";
import { tr } from "../shared/i18n.js";

/** 手动加的模型：只有 id 必填，其余不填就照抄同家已发现模型的档位 */
export interface ManualModel {
  id: string;
  label?: string;
  efforts?: Effort[];
  defaultEffort?: Effort;
  contextWindow?: number;
}

const FALLBACK_EFFORTS: Effort[] = ["low", "medium", "high"];

/**
 * 合并「CLI 自动发现」和「你手动加的」。
 * 同 id 时手动填的字段覆盖发现的（比如改显示名、补上下文窗口）；新 id 追加在后面。
 */
export function mergeModels(discovered: ModelInfo[], manual: ManualModel[]): ModelInfo[] {
  const out: ModelInfo[] = discovered.map((m) => ({ ...m, source: "discovered" }));
  const index = new Map(out.map((m, i) => [m.id, i]));
  const efforts = out[0]?.efforts.length ? out[0].efforts : FALLBACK_EFFORTS;
  for (const m of manual) {
    const id = m.id.trim();
    if (!id) continue;
    const defined = Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)) as ManualModel;
    const i = index.get(id);
    if (i !== undefined) {
      out[i] = { ...out[i]!, ...defined, id };
      continue;
    }
    index.set(id, out.length);
    out.push({ efforts, label: id, ...defined, id, source: "manual" });
  }
  return out;
}

export function modelsFile(): string {
  return process.env.AIWG_MODELS_FILE ?? join(homedir(), ".ai-workgroup", "models.json");
}

/**
 * 每家一份手动模型表，存在 ~/.ai-workgroup/models.json。
 * 手动 id 原样交给 CLI，对不对由开会话时 CLI 自己报错。
 */
export class ModelRegistry {
  private manual: Record<string, ManualModel[]> = {};

  constructor(private readonly file = modelsFile()) {}

  async load(): Promise<void> {
    try {
      this.manual = JSON.parse(await readFile(this.file, "utf8")) as Record<string, ManualModel[]>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      this.manual = {};
    }
  }

  manualFor(providerId: string): ManualModel[] {
    return this.manual[providerId] ?? [];
  }

  async add(providerId: string, model: ManualModel): Promise<void> {
    const id = model.id.trim();
    if (!id) throw new Error(tr("模型 id 不能为空", "Model ID can't be empty"));
    const list = this.manualFor(providerId).filter((m) => m.id !== id);
    this.manual[providerId] = [...list, { ...model, id }];
    await this.save(providerId);
  }

  async remove(providerId: string, id: string): Promise<void> {
    this.manual[providerId] = this.manualFor(providerId).filter((m) => m.id !== id);
    await this.save(providerId);
  }

  /** 发现失败（CLI 没装、离线）时也照样列出手动加的 */
  async list(adapter: ProviderAdapter): Promise<{ models: ModelInfo[]; discoveryError?: string }> {
    let discovered: ModelInfo[] = [];
    let discoveryError: string | undefined;
    try {
      discovered = await adapter.listModels();
    } catch (e) {
      discoveryError = e instanceof Error ? e.message : String(e);
    }
    return { models: mergeModels(discovered, this.manualFor(adapter.id)), discoveryError };
  }

  /** 手动表变了（加、删）时通知，观察者据此立即刷新 */
  onManualChange: ((providerId: string) => void) | undefined;

  private async save(providerId?: string): Promise<void> {
    await this.write();
    if (providerId) this.onManualChange?.(providerId);
  }

  private async write(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(this.manual, null, 2) + "\n", "utf8");
  }
}

export interface ModelListChange {
  providerId: string;
  models: ModelInfo[];
  added: string[];
  removed: string[];
  /** 档位、显示名等变了的 id */
  changed: string[];
  discoveryError?: string;
}

/** 用了已经不在列表里的模型的成员（模型下架、改名）：界面上标出来，让你换一个 */
export function membersOnMissingModels<M extends { providerId: string; model: string }>(
  members: M[],
  lists: ReadonlyMap<string, ModelInfo[]>,
): M[] {
  return members.filter((m) => {
    const list = lists.get(m.providerId);
    return list !== undefined && list.length > 0 && !list.some((x) => x.id === m.model);
  });
}

/**
 * 模型列表：软件启动时问一次各家 CLI，之后只在你点「刷新」时再问（不定时自动刷新）；
 * 手动表一改立即刷新，只在真有变化时通知。
 * 某家这次发现失败时保留上次成功的列表，不会把模型「刷没」。
 */
export class ModelWatcher {
  private readonly lists = new Map<string, ModelInfo[]>();
  private timer: NodeJS.Timeout | undefined;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(
    private readonly adapters: ProviderAdapter[],
    private readonly registry: ModelRegistry,
    private readonly onChange: (change: ModelListChange) => void,
  ) {
    registry.onManualChange = (id) => void this.refresh(id);
  }

  /** 当前快照，key 是 providerId */
  snapshot(): ReadonlyMap<string, ModelInfo[]> {
    return this.lists;
  }

  /** 启动时拿一次；给了 intervalMs 才定时刷新（软件里不用，只靠手动刷新） */
  start(intervalMs?: number): Promise<void> {
    this.stop();
    if (intervalMs) {
      this.timer = setInterval(() => void this.refresh(), intervalMs);
      this.timer.unref();
    }
    return this.refresh();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 接入方式被删掉了：忘掉它的列表 */
  forget(providerId: string): void {
    this.lists.delete(providerId);
  }

  /** 刷新一家或全部；同一家正在刷新时复用那次 */
  async refresh(providerId?: string): Promise<void> {
    const targets = this.adapters.filter((a) => !providerId || a.id === providerId);
    await Promise.all(targets.map((a) => this.refreshOne(a)));
  }

  private refreshOne(adapter: ProviderAdapter): Promise<void> {
    const running = this.inflight.get(adapter.id);
    if (running) return running;
    const p = (async () => {
      const { models: fresh, discoveryError } = await this.registry.list(adapter);
      const prev = this.lists.get(adapter.id);
      // 发现失败：手动模型照常更新，但不删掉上次发现到的
      const models =
        discoveryError && prev
          ? mergeModels(
              prev.filter((m) => m.source !== "manual"),
              this.registry.manualFor(adapter.id),
            )
          : fresh;
      const before = new Map((prev ?? []).map((m) => [m.id, JSON.stringify(m)]));
      const after = new Map(models.map((m) => [m.id, JSON.stringify(m)]));
      const added = [...after.keys()].filter((id) => !before.has(id));
      const removed = [...before.keys()].filter((id) => !after.has(id));
      const changed = [...after].filter(([id, v]) => before.has(id) && before.get(id) !== v).map(([id]) => id);
      this.lists.set(adapter.id, models);
      if (prev === undefined || added.length || removed.length || changed.length || discoveryError) {
        this.onChange({ providerId: adapter.id, models, added, removed, changed, discoveryError });
      }
    })().finally(() => this.inflight.delete(adapter.id));
    this.inflight.set(adapter.id, p);
    return p;
  }
}

// 导入的 API 接入：配置存 sqlite（不含 Key），Key 经注入的加密器（Electron safeStorage）加密后单独存一个文件。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { apiRoot, type ApiProviderConfig } from "../shared/api-providers.js";
import { tr } from "../shared/i18n.js";
import type { Store } from "./store.js";

/** 加解密器：主进程用 Electron 的 safeStorage；单测注入一个假的。Hub 本身不碰明文落盘。 */
export interface SecretBox {
  /** 能不能用（Linux 没有钥匙串时 safeStorage 不可用） */
  available(): boolean;
  /** 返回 base64 密文 */
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

const SETTING = "apiProviders";
const binding = (url: string) => createHash("sha256").update(apiRoot(url)).digest("hex");

export class ApiProviderStore {
  private readonly configs = new Map<string, ApiProviderConfig>();
  /** 解密后的 Key 只放内存 */
  private readonly plain = new Map<string, string>();
  private cipher: Record<string, string> = {};

  constructor(
    private readonly store: Store,
    private readonly keysFile: string,
    private readonly box: SecretBox | undefined,
  ) {
    for (const c of store.getSetting<ApiProviderConfig[]>(SETTING) ?? []) this.configs.set(c.id, c);
    try {
      if (existsSync(keysFile)) this.cipher = JSON.parse(readFileSync(keysFile, "utf8")) as Record<string, string>;
    } catch {
      this.cipher = {};
    }
  }

  list(): ApiProviderConfig[] {
    return [...this.configs.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): ApiProviderConfig | undefined {
    return this.configs.get(id);
  }

  /** 取明文 Key（只在内存里用） */
  key(id: string): string {
    // 密钥文件和 SQLite 无法一起原子提交。若上次换站时崩溃，拒绝把新 Key 交给旧地址。
    const site = this.cipher["site:" + id];
    if (site && site !== binding(this.configs.get(id)?.baseUrl ?? "")) throw new Error(tr("密钥与接入地址不一致，请重新填写对应的 API Key", "The key doesn't match the provider URL. Enter the API key for this provider again."));
    const cached = this.plain.get(id);
    if (cached !== undefined) return cached;
    const c = this.cipher[id];
    if (!c) throw new Error(tr("这个接入还没有保存 Key，请在「模型与接入」里重新填", "No key is saved for this provider. Enter it again in Models & providers."));
    if (!this.box) throw new Error(tr("当前环境不能解密 API Key", "API keys can't be decrypted in this environment"));
    let k: string;
    try {
      k = this.box.decrypt(c);
    } catch {
      throw new Error(tr("API Key 解不开（可能换了电脑或系统账户），请在「模型与接入」里重新填", "The API key can't be decrypted (maybe a different computer or system account). Enter it again in Models & providers."));
    }
    this.plain.set(id, k);
    return k;
  }

  hasKey(id: string): boolean {
    return this.plain.has(id) || id in this.cipher;
  }

  save(config: ApiProviderConfig, apiKey?: string): void {
    if (apiKey !== undefined) {
      if (!this.box || !this.box.available()) throw new Error(tr("当前系统不能加密保存 API Key（没有可用的系统钥匙串），为了安全不保存明文", "This system can't store the API key encrypted (no system keychain available), and it won't be saved in plain text."));
      const next = { ...this.cipher, [config.id]: this.box.encrypt(apiKey), ["site:" + config.id]: binding(config.baseUrl) };
      this.writeKeys(next);
      this.cipher = next;
      this.plain.delete(config.id);
    }
    const previous = this.configs.get(config.id);
    this.configs.set(config.id, config);
    try {
      this.persist();
    } catch (error) {
      if (previous) this.configs.set(config.id, previous);
      else this.configs.delete(config.id);
      throw error;
    }
    if (apiKey !== undefined) this.plain.set(config.id, apiKey);
  }

  remove(id: string): void {
    this.configs.delete(id);
    this.plain.delete(id);
    if (id in this.cipher) {
      delete this.cipher[id];
      delete this.cipher["site:" + id];
      this.writeKeys();
    }
    this.persist();
  }

  private persist(): void {
    this.store.setSetting(SETTING, this.list());
  }

  private writeKeys(keys = this.cipher): void {
    mkdirSync(dirname(this.keysFile), { recursive: true });
    const tmp = `${this.keysFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(keys, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.keysFile);
  }
}

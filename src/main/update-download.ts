import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { LATEST_API, releaseDifference, stableVersion } from "../hub/updates.js";
import { tr } from "../shared/i18n.js";

export type InstallKind = "portable" | "setup" | "unpacked";
export interface PackageInfo {
  url: string;
  sha256: string;
  size: number;
  name: string;
}

export async function resolvePackage(
  version: string,
  current: string,
  kind: InstallKind,
  signal: AbortSignal,
  request = fetch,
): Promise<PackageInfo> {
  const res = await request(LATEST_API, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "CrewDesk" },
  });
  if (!res.ok) throw Error(tr("无法获取更新信息，请重新检查。", "Cannot load release information. Check again."));
  const rel = (await res.json()) as {
    tag_name: string;
    prerelease: boolean;
    draft: boolean;
    assets: { name: string; size: number; digest: string; state: string; browser_download_url: string }[];
  };
  if (
    !version ||
    version !== stableVersion(rel.tag_name) ||
    releaseDifference(version, current) <= 0 ||
    rel.draft !== false ||
    rel.prerelease !== false
  )
    throw Error(tr("正式版已变化，请重新检查。", "The release has changed. Check again."));
  const name =
    kind === "setup"
      ? `CrewDesk-Setup-${version}.exe`
      : kind === "portable"
        ? `CrewDesk-${version}-portable.exe`
        : `CrewDesk-${version}-win-x64.zip`;
  const url = `https://github.com/FriedOnion2/CrewDesk/releases/download/${rel.tag_name}/${name}`;
  const asset = rel.assets.find((a) => a.name === name && a.state === "uploaded" && a.browser_download_url === url);
  if (
    !asset ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > 1024 ** 3 ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
  )
    throw Error(
      tr("没有匹配且可校验的更新包，请查看发布页。", "No verifiable package for this installation. See releases."),
    );
  return { name, url, sha256: asset.digest.slice(7), size: asset.size };
}

export async function downloadPackage(
  info: PackageInfo,
  file: string,
  signal: AbortSignal,
  progress: (percent: number) => void,
  request = fetch,
) {
  const res = await request(info.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(1800000)]) });
  if (!res.ok || !res.body) throw Error(tr("下载失败，请检查网络。", "Download failed. Check your connection."));
  let size = 0,
    percent = 0;
  const hash = createHash("sha256");
  const fd = await open(file, "wx");
  const mismatch = tr("更新包校验失败，已停止安装。", "Package verification failed. Installation stopped.");
  try {
    for await (const chunk of res.body) {
      signal.throwIfAborted();
      size += chunk.byteLength;
      if (size > info.size) throw Error(mismatch);
      hash.update(chunk);
      await fd.writeFile(chunk);
      const next = Math.floor((size / info.size) * 100);
      if (next !== percent) progress((percent = next));
    }
    if (size !== info.size || hash.digest("hex") !== info.sha256) throw Error(mismatch);
    await fd.sync();
  } finally {
    await fd.close();
  }
}

/** A busy sample resets the entire grace period. */
export class IdleWindow {
  private since?: number;
  remaining(blocked: boolean, now = Date.now()) {
    if (blocked) this.since = undefined;
    else this.since ??= now;
    return Math.max(0, Math.ceil((10000 - (now - (this.since ?? now))) / 1000));
  }
}

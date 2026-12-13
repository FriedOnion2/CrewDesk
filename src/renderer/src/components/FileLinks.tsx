import { tr } from "../../../shared/i18n.js";
// 群消息里提到的文件：问过 Hub 确实存在的才变成链接。点一下先在应用里预览（看不了的交给默认程序），Ctrl+点击直接用默认程序打开，Shift+点击在文件夹里显示。
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { hub, previewInApp } from "../actions";
import { bridge } from "../bridge";

/** 这段文字是谁在哪个群里说的：成员说的相对路径先按它自己的工作目录找 */
export interface FileScope {
  groupId: string;
  memberId: string | null;
}

const ScopeCtx = createContext<FileScope | null>(null);

/** 包住要识别文件路径的正文。不包（SPEC 预览、打字中的气泡）就不识别 */
export function FileLinkScope({ groupId, memberId, children }: FileScope & { children: ReactNode }) {
  return <ScopeCtx.Provider value={{ groupId, memberId }}>{children}</ScopeCtx.Provider>;
}

/** 解析结果缓存：找到的一直记着；没找到的过一会儿再问（成员可能刚建了这个文件） */
const MISS_TTL = 15_000;
const cache = new Map<string, { abs: string | null; at: number }>();
const pending = new Map<string, { scope: FileScope; paths: Map<string, ((abs: string | null) => void)[]> }>();

function keyOf(scope: FileScope, path: string): string {
  return `${scope.groupId}|${scope.memberId ?? ""}|${path}`;
}

/** 同一时刻渲染出来的路径攒成一批问 Hub */
function resolvePath(scope: FileScope, path: string): Promise<string | null> {
  const hit = cache.get(keyOf(scope, path));
  if (hit && (hit.abs !== null || Date.now() - hit.at < MISS_TTL)) return Promise.resolve(hit.abs);
  const batchKey = `${scope.groupId}|${scope.memberId ?? ""}`;
  let batch = pending.get(batchKey);
  if (!batch) {
    const b = { scope, paths: new Map<string, ((abs: string | null) => void)[]>() };
    pending.set(batchKey, b);
    batch = b;
    window.setTimeout(() => {
      pending.delete(batchKey);
      const list = [...b.paths.keys()];
      const settle = (res: (string | null)[]) =>
        list.forEach((p, i) => {
          const abs = res[i] ?? null;
          cache.set(keyOf(b.scope, p), { abs, at: Date.now() });
          for (const done of b.paths.get(p) ?? []) done(abs);
        });
      // 查不了（比如 Hub 报错）就当都不存在，不弹提示
      bridge.call("resolveMentionedPaths", b.scope.groupId, b.scope.memberId, list).then(settle, () => settle([]));
    }, 40);
  }
  return new Promise((resolve) => {
    const waiters = batch.paths.get(path) ?? [];
    waiters.push(resolve);
    batch.paths.set(path, waiters);
  });
}

/** 一处提到的路径：存在就是可点的链接，不存在就原样显示 children */
export function FileRef({ path, children }: { path: string; children: ReactNode }) {
  const scope = useContext(ScopeCtx);
  const [abs, setAbs] = useState<string | null>(() => (scope ? (cache.get(keyOf(scope, path))?.abs ?? null) : null));
  const groupId = scope?.groupId;
  const memberId = scope?.memberId ?? null;
  useEffect(() => {
    if (!groupId) return;
    let alive = true;
    void resolvePath({ groupId, memberId }, path).then((a) => alive && setAbs(a));
    return () => {
      alive = false;
    };
  }, [groupId, memberId, path]);
  if (!scope || !abs) return <>{children}</>;
  return (
    <a
      className="md-file"
      href="#"
      role="button"
      title={`${abs}\n${tr("点击在应用里预览 · Ctrl+点击用默认程序打开 · Shift+点击在文件夹中显示", "Click to preview in the app · Ctrl+click to open with the default program · Shift+click to show in folder")}`}
      onClick={(e) => {
        e.preventDefault();
        if (e.shiftKey || e.ctrlKey || e.metaKey) void hub("openGroupFile", scope.groupId, abs, e.shiftKey).catch(() => undefined);
        else previewInApp(scope.groupId, abs);
      }}
    >
      {children}
    </a>
  );
}

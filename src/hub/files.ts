// 文件区：列项目目录、预览文件。只读，而且只认几个根目录（项目目录、成员工作区、附件目录），符号链接解开后再判断。
import { open, readdir, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tr } from "../shared/i18n.js";
import type { DirEntry, FilePreview } from "../shared/types.js";

/** 文本预览最多读这么多（再大就截断） */
export const PREVIEW_TEXT_BYTES = 512 * 1024;
/** 图片预览上限（转成 data URL 发给界面） */
export const PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024;
/** 一层目录最多列这么多项 */
export const DIR_LIMIT = 2000;

/** 照常列出，但标灰、默认不展开（和编辑器的资源管理器一样） */
const DIMMED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "out", "build", "release", ".next", "target"]);

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * 把路径解析成真实路径，并确认它落在某个允许的根目录里。
 * 相对路径按第一个根（项目目录）解析。不在里面就抛错，不泄露目录外的内容。
 */
export async function resolveAllowed(path: string, roots: string[]): Promise<string> {
  if (!path.trim()) throw new Error(tr("路径不能为空", "Path can't be empty"));
  const abs = isAbsolute(path) ? resolve(path) : resolve(roots[0]!, path);
  let real: string;
  try {
    real = await realpath(abs);
  } catch {
    throw new Error(tr(`文件不存在：${path}`, `File not found: ${path}`));
  }
  for (const r of roots) {
    let rr: string;
    try {
      rr = await realpath(r);
    } catch {
      continue;
    }
    if (inside(rr, real)) return real;
  }
  throw new Error(tr("只能查看项目目录、成员工作区和群附件里的文件", "Only files in the project folder, member workspaces and group attachments can be viewed"));
}

/** 路径后面的行号、列号（`a.ts:42`、`a.ts:42:7`、`a.ts#L42`）：打开文件时用不上，去掉 */
export function stripLineSuffix(p: string): string {
  return p.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, "");
}

/**
 * 群消息里提到的路径：依次按几个基准目录（发言成员的工作目录、项目目录）解析，
 * 第一个真实存在、而且落在允许的根目录里的就是它。找不到返回 null。
 */
export async function resolveMentioned(path: string, bases: string[], roots: string[]): Promise<string | null> {
  const p = stripLineSuffix(path.trim());
  if (!p || p.length > 1024 || p.includes("\0")) return null;
  const candidates = isAbsolute(p) ? [resolve(p)] : bases.map((b) => resolve(b, p));
  for (const c of candidates) {
    try {
      return await resolveAllowed(c, roots);
    } catch {
      // 不存在或不在允许的目录里：试下一个
    }
  }
  return null;
}

/** 列一层目录：文件夹在前，按名字排；路径用 / 分隔、相对项目目录 */
export async function listDir(rootDir: string, rel: string): Promise<DirEntry[]> {
  const root = await realpath(rootDir);
  const dir = await resolveAllowed(rel || ".", [root]);
  const items = await readdir(dir, { withFileTypes: true });
  const out: DirEntry[] = [];
  for (const d of items.slice(0, DIR_LIMIT)) {
    const full = join(dir, d.name);
    let isDir = d.isDirectory();
    let size = 0;
    let mtime = 0;
    try {
      const s = await stat(full);
      isDir = s.isDirectory();
      size = isDir ? 0 : s.size;
      mtime = s.mtimeMs;
    } catch {
      // 坏的符号链接之类：照样列出来
    }
    out.push({
      name: d.name,
      path: relative(root, full).split(sep).join("/"),
      dir: isDir,
      size,
      mtime,
      ...(DIMMED.has(d.name) ? { dimmed: true } : {}),
    });
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, "zh-CN", { numeric: true }) : a.dir ? -1 : 1));
  return out;
}

/** 文本、图片直接给内容；二进制和太大的只给大小，让界面提示用默认程序打开 */
export async function previewFile(path: string, roots: string[]): Promise<FilePreview> {
  const real = await resolveAllowed(path, roots);
  const s = await stat(real);
  if (s.isDirectory()) return { path: real, size: 0, mtime: s.mtimeMs, kind: "dir" };
  const ext = extname(real).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (mime) {
    if (s.size > PREVIEW_IMAGE_BYTES) return { path: real, size: s.size, mtime: s.mtimeMs, kind: "too_big" };
    const buf = await readHead(real, s.size);
    return { path: real, size: s.size, mtime: s.mtimeMs, kind: "image", dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
  }
  const buf = await readHead(real, Math.min(s.size, PREVIEW_TEXT_BYTES));
  if (looksBinary(buf)) return { path: real, size: s.size, mtime: s.mtimeMs, kind: "binary" };
  return { path: real, size: s.size, mtime: s.mtimeMs, kind: "text", text: buf.toString("utf8"), ...(s.size > PREVIEW_TEXT_BYTES ? { truncated: true } : {}) };
}

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** 前 8KB 里有 NUL 就当二进制 */
function looksBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}

import { tr } from "./i18n.js";
// unified diff 解析：按文件、按段（hunk）拆开，给 diff 卡和「审查改动」用。纯函数，界面和测试都能用。

export type DLine = { t: "add" | "del" | "ctx" | "hunk" | "note"; text: string; o?: number; n?: number };

export interface DHunk {
  /** @@ -a,b +c,d @@ 那一行 */
  header: string;
  /** 这一段的行（不含 header） */
  lines: DLine[];
  add: number;
  del: number;
}

export interface DFile {
  path: string;
  add: number;
  del: number;
  /** 全部行（含 hunk 头），diff 卡直接画 */
  lines: DLine[];
  hunks: DHunk[];
  tag?: string;
  /** 二进制文件（tag 是显示文字，按语言变，判断用这个） */
  binary?: boolean;
}

export function parseDiff(diff: string, fallbackPath: string): DFile[] {
  const files: DFile[] = [];
  let cur: DFile | null = null;
  let hunk: DHunk | null = null;
  let o = 0;
  let n = 0;
  const start = (path: string) => {
    cur = { path, add: 0, del: 0, lines: [], hunks: [] };
    hunk = null;
    files.push(cur);
  };
  for (const raw of diff.replace(/\r/g, "").replace(/\n$/, "").split("\n")) {
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (git) {
      start(git[2]!);
      continue;
    }
    if (!cur) start(fallbackPath);
    const f = cur!;
    if (/^(index |similarity |dissimilarity |old mode |new mode )/.test(raw)) continue;
    if (raw.startsWith("new file mode")) {
      f.tag = tr("新文件", "New file");
      continue;
    }
    if (raw.startsWith("deleted file mode")) {
      f.tag = tr("已删除", "Deleted");
      continue;
    }
    if (raw.startsWith("rename from") || raw.startsWith("rename to")) {
      f.tag = tr("重命名", "Renamed");
      continue;
    }
    if (raw.startsWith("--- ") || raw.startsWith("+++ ")) {
      if (raw.startsWith("+++ ") && !raw.includes("/dev/null") && files.length === 1 && f.path === fallbackPath) {
        f.path = raw.slice(4).replace(/^b\//, "");
      }
      continue;
    }
    if (raw.startsWith("Binary files")) {
      f.tag = tr("二进制", "Binary");
      f.binary = true;
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) {
      o = Number(h[1]);
      n = Number(h[2]);
      f.lines.push({ t: "hunk", text: raw });
      hunk = { header: raw, lines: [], add: 0, del: 0 };
      f.hunks.push(hunk);
      continue;
    }
    let line: DLine;
    if (raw.startsWith("+")) {
      f.add++;
      line = { t: "add", text: raw.slice(1), n: n++ };
    } else if (raw.startsWith("-")) {
      f.del++;
      line = { t: "del", text: raw.slice(1), o: o++ };
    } else if (raw.startsWith("\\") || raw.startsWith("…")) {
      line = { t: "note", text: raw.replace(/^\\\s*/, "") };
    } else {
      line = { t: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, o: o++, n: n++ };
    }
    f.lines.push(line);
    const hk = hunk as DHunk | null;
    if (hk) {
      hk.lines.push(line);
      if (line.t === "add") hk.add++;
      if (line.t === "del") hk.del++;
    }
  }
  return files;
}

/** 这一段改了新文件里的哪几行；整段都是删除时给旧文件的行号 */
export function hunkRange(h: DHunk): { side: "new" | "old"; from: number; to: number } | null {
  const changed = h.lines.filter((l) => l.t === "add" || l.t === "del");
  const added = changed.filter((l) => l.t === "add" && l.n !== undefined);
  if (added.length) return { side: "new", from: added[0]!.n!, to: added[added.length - 1]!.n! };
  const deleted = changed.filter((l) => l.o !== undefined);
  if (deleted.length) return { side: "old", from: deleted[0]!.o!, to: deleted[deleted.length - 1]!.o! };
  return null;
}

export interface ReviewComment {
  path: string;
  hunk: DHunk;
  text: string;
}

/** 摘要里每段最多带几行改动 */
const EXCERPT_LINES = 12;

/** 把审查意见拼成一条 @ 成员的消息：每条带文件、行号和这段改动的摘录 */
export function reviewMessage(memberName: string, cardTitle: string, comments: ReviewComment[], overall = ""): string {
  const parts = [`@${memberName} 审查「${cardTitle}」的意见（${comments.length} 条），改完再交一张 diff 卡：`];
  if (overall.trim()) parts.push(overall.trim());
  comments.forEach((c, i) => {
    const r = hunkRange(c.hunk);
    const where = r ? `${r.side === "old" ? "原文件" : ""}第 ${r.from === r.to ? r.from : `${r.from}–${r.to}`} 行` : "";
    const body = c.hunk.lines.filter((l) => l.t !== "note");
    const shown = body.slice(0, EXCERPT_LINES).map((l) => `${l.t === "add" ? "+" : l.t === "del" ? "-" : " "}${l.text}`);
    if (body.length > EXCERPT_LINES) shown.push(`…（这一段还有 ${body.length - EXCERPT_LINES} 行）`);
    parts.push(`${i + 1}. \`${c.path}\`${where ? ` ${where}` : ""}：${c.text.trim()}\n\`\`\`diff\n${shown.join("\n")}\n\`\`\``);
  });
  return parts.join("\n\n");
}

export interface TreeNode {
  name: string;
  /** 目录或文件的完整路径 */
  path: string;
  children: TreeNode[];
  /** 文件节点才有 */
  file?: string;
}

/** 文件路径 → 目录树；只有一个子目录的目录合并成「a/b/c」一行；目录在前，按名字排 */
export function fileTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [] };
  for (const p of paths) {
    const segs = p.split("/").filter(Boolean);
    let node = root;
    segs.forEach((seg, i) => {
      const isFile = i === segs.length - 1;
      const path = segs.slice(0, i + 1).join("/");
      let child = node.children.find((c) => c.name === seg && !!c.file === isFile);
      if (!child) {
        child = { name: seg, path, children: [], ...(isFile ? { file: p } : {}) };
        node.children.push(child);
      }
      node = child;
    });
  }
  const tidy = (n: TreeNode): TreeNode => {
    let cur = n;
    while (!cur.file && cur.children.length === 1 && !cur.children[0]!.file && cur !== root) {
      const only = cur.children[0]!;
      cur = { ...only, name: `${cur.name}/${only.name}` };
    }
    const children = cur.children.map(tidy).sort((a, b) => (!!a.file === !!b.file ? a.name.localeCompare(b.name) : a.file ? 1 : -1));
    return { ...cur, children };
  };
  return tidy(root).children;
}

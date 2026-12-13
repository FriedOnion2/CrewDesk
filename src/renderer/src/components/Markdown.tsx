import { tr } from "../../../shared/i18n.js";
// 轻量 Markdown：直接产出 React 元素，从不把成员的文字当 HTML 渲染。
// 支持段落（保留单个换行）、标题、列表（可嵌套、任务勾选）、引用、分割线、表格、围栏代码（带复制和简单高亮）、
// 行内代码、粗体、斜体、删除线、链接（只放行 http/https/mailto）、裸链接和 @ 提及。
import { memo, useMemo, useState, type ReactNode } from "react";
import { BARE_PATH_SOURCE, codeLooksLikePath } from "../../../shared/paths.js";
import { cx } from "../util";
import { EvRefLink } from "./EvRef";
import { FileRef } from "./FileLinks";
import { ICheck, ICopy } from "./icons";

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeHref(url: string): string | null {
  const u = url.trim();
  return /^(https?:|mailto:)/i.test(u) ? u : null;
}

// ---------- 行内 ----------
const INLINE_PARTS = [
  "(?<code>`+)(?<codeBody>[\\s\\S]*?[^`])\\k<code>(?!`)",
  "\\[(?<linkText>[^\\]\\n]+)\\]\\((?<linkUrl>[^)\\s]+)(?:\\s+\"[^\"]*\")?\\)",
  BARE_PATH_SOURCE,
  "(?<auto>https?:\\/\\/[^\\s<>()（）\\[\\]，。；：！？、]+[^\\s<>()（）\\[\\]，。；：！？、.,;:!?'\"])",
  // 「#1443」引用群里的某一条（前面不能紧贴字母数字、#、&、/，免得误伤网址锚点和 &#123;）
  "(?<![\\w#&/])#(?<evRef>\\d{1,7})(?![\\w])",
  "\\*\\*(?<b1>(?!\\s)[\\s\\S]+?)\\*\\*",
  "(?<![\\w\\\\])__(?<b2>(?!\\s)[\\s\\S]+?)__(?!\\w)",
  "~~(?<del>(?!\\s)[\\s\\S]+?)~~",
  "(?<![\\w*\\\\])\\*(?<i1>(?![\\s*])[^*\\n]+?)\\*(?!\\w)",
  "(?<![\\w\\\\])_(?<i2>(?![\\s_])[^_\\n]+?)_(?![\\w])",
  "\\\\(?<esc>[\\\\`*_{}\\[\\]()#+\\-.!~@|>])",
];

function makeInlineRe(names: string[]): RegExp {
  const parts = [...INLINE_PARTS];
  if (names.length) parts.push(`(?<at>@(?:${names.map(escapeRe).join("|")}))`);
  return new RegExp(parts.join("|"), "g");
}

const reCache = new Map<string, RegExp>();
function inlineRe(names: string[]): RegExp {
  const key = names.join("\u0000");
  let re = reCache.get(key);
  if (!re) {
    re = makeInlineRe(names);
    if (reCache.size > 32) reCache.clear();
    reCache.set(key, re);
  }
  return new RegExp(re.source, "g");
}

function inline(text: string, names: string[], keyBase = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = inlineRe(names);
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    const g = m.groups ?? {};
    const key = `${keyBase}-${k++}`;
    if (g.code !== undefined) {
      const body = (g.codeBody ?? "").replace(/^ (.*) $/, "$1");
      const code = <code className="md-code">{body}</code>;
      out.push(
        codeLooksLikePath(body) ? (
          <FileRef key={key} path={body}>
            {code}
          </FileRef>
        ) : (
          <code key={key} className="md-code">
            {body}
          </code>
        ),
      );
    } else if (g.path !== undefined) {
      out.push(
        <FileRef key={key} path={g.path}>
          {g.path}
        </FileRef>,
      );
    } else if (g.linkText !== undefined) {
      const href = safeHref(g.linkUrl ?? "");
      out.push(
        href ? (
          <a key={key} href={href} target="_blank" rel="noreferrer noopener" title={href}>
            {inline(g.linkText, names, key)}
          </a>
        ) : (
          <span key={key}>{g.linkText}</span>
        ),
      );
    } else if (g.auto !== undefined) {
      out.push(
        <a key={key} href={g.auto} target="_blank" rel="noreferrer noopener">
          {g.auto}
        </a>,
      );
    } else if (g.evRef !== undefined) {
      out.push(<EvRefLink key={key} id={Number(g.evRef)} />);
    } else if (g.b1 !== undefined || g.b2 !== undefined) {
      out.push(<strong key={key}>{inline(g.b1 ?? g.b2 ?? "", names, key)}</strong>);
    } else if (g.del !== undefined) {
      out.push(<del key={key}>{inline(g.del, names, key)}</del>);
    } else if (g.i1 !== undefined || g.i2 !== undefined) {
      out.push(<em key={key}>{inline(g.i1 ?? g.i2 ?? "", names, key)}</em>);
    } else if (g.esc !== undefined) {
      out.push(g.esc);
    } else if (g.at !== undefined) {
      out.push(
        <span key={key} className="mention">
          {g.at}
        </span>,
      );
    } else {
      out.push(m[0]);
    }
    last = i + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return withCaret(out, keyBase);
}

/** 流式输出时文本末尾带一个哨兵字符，渲染成闪动的光标，让它紧贴最后一个字 */
const CARET = "\uE000";
function withCaret(nodes: ReactNode[], keyBase: string): ReactNode[] {
  const i = nodes.findIndex((n) => typeof n === "string" && n.includes(CARET));
  if (i < 0) return nodes;
  const s = nodes[i] as string;
  const [a, b] = [s.slice(0, s.indexOf(CARET)), s.slice(s.indexOf(CARET) + 1)];
  return [...nodes.slice(0, i), a, <span key={`${keyBase}-caret`} className="stream-caret" aria-hidden="true" />, b, ...nodes.slice(i + 1)];
}

/** 段落里的单个换行保留成 <br> */
function inlineLines(lines: string[], names: string[], keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((l, idx) => {
    if (idx > 0) out.push(<br key={`${keyBase}-br${idx}`} />);
    out.push(...inline(l.replace(/\s+$/, ""), names, `${keyBase}-${idx}`));
  });
  return out;
}

// ---------- 代码高亮 ----------
const KW = new Set(
  (
    "abstract as async await break case catch class const continue debugger default def del delete do elif else enum except export extends false final finally fn for from func function go if impl implements import in instanceof interface let loop match mod module mut new nil none not null of or and package pass private protected pub public raise readonly return self static struct super switch this throw true try type typeof undefined use var void while with yield lambda None True False echo fi then esac done local"
  ).split(" "),
);
const HASH_COMMENT = new Set(["py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "rb", "ruby", "ps1", "powershell", "dockerfile", "make", "makefile", "r", "conf", "ini"]);
const PLAIN = new Set(["text", "txt", "plain", "md", "markdown", "log", "output"]);

function highlight(code: string, lang: string): ReactNode[] {
  const l = lang.toLowerCase();
  if (l === "diff" || l === "patch") {
    return code.split("\n").map((line, i) => (
      <span key={i} className={line.startsWith("+") ? "tok-add" : line.startsWith("-") ? "tok-del" : line.startsWith("@@") ? "tok-hunk" : undefined}>
        {line}
        {"\n"}
      </span>
    ));
  }
  if (PLAIN.has(l)) return [code];
  const hash = HASH_COMMENT.has(l);
  const parts = [
    "(?<c>\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|<!--[\\s\\S]*?-->" + (hash ? "|#[^\\n]*" : "") + ")",
    "(?<s>\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'|`(?:[^`\\\\]|\\\\.)*`)",
    "(?<n>\\b(?:0x[\\da-fA-F]+|\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b)",
    "(?<w>[A-Za-z_$][\\w$]*)(?<call>\\s*\\()?",
  ];
  const re = new RegExp(parts.join("|"), "g");
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of code.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(code.slice(last, i));
    const g = m.groups ?? {};
    if (g.c !== undefined) out.push(<span key={k++} className="tok-c">{g.c}</span>);
    else if (g.s !== undefined) out.push(<span key={k++} className="tok-s">{g.s}</span>);
    else if (g.n !== undefined) out.push(<span key={k++} className="tok-n">{g.n}</span>);
    else if (g.w !== undefined) {
      if (KW.has(g.w)) out.push(<span key={k++} className="tok-k">{g.w}</span>);
      else if (g.call) out.push(<span key={k++} className="tok-f">{g.w}</span>);
      else if (/^[A-Z][A-Za-z0-9]+$/.test(g.w)) out.push(<span key={k++} className="tok-t">{g.w}</span>);
      else out.push(g.w);
      if (g.call) out.push(g.call);
    }
    last = i + m[0].length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

export function CopyButton({ text, label = tr("复制", "Copy") }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={cx("copy-btn", done && "done")}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          window.setTimeout(() => setDone(false), 1400);
        }
      }}
      aria-label={label}
    >
      {done ? <ICheck size={14} /> : <ICopy size={14} />}
      <span>{done ? tr("已复制", "Copied") : label}</span>
    </button>
  );
}

export function CodeBlock({ code: raw, lang, open }: { code: string; lang: string; open?: boolean }) {
  const caret = raw.includes(CARET);
  const code = caret ? raw.replace(CARET, "") : raw;
  const body = useMemo(() => highlight(code, lang), [code, lang]);
  return (
    <div className="md-pre">
      <div className="md-pre-head">
        <span className="md-lang">{lang || tr("代码", "Code")}</span>
        {!open && <CopyButton text={code} />}
      </div>
      <pre>
        <code>
          {body}
          {caret && <span className="stream-caret" aria-hidden="true" />}
        </code>
      </pre>
    </div>
  );
}

// ---------- 块级 ----------
type ListItem = { lines: string[]; task?: boolean; checked?: boolean };

const RE_FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const RE_HEAD = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const RE_QUOTE = /^ {0,3}>\s?/;
const RE_UL = /^( *)([-*+])\s+(.*)$/;
const RE_OL = /^( *)(\d{1,3})[.)]\s+(.*)$/;
const RE_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

function isBlockStart(line: string, next: string | undefined): boolean {
  return RE_FENCE.test(line) || RE_HEAD.test(line) || RE_HR.test(line) || RE_QUOTE.test(line) || RE_UL.test(line) || RE_OL.test(line) || (line.includes("|") && next !== undefined && RE_TABLE_SEP.test(next));
}

function blocks(src: string, names: string[], keyBase: string, streaming: boolean): ReactNode[] {
  const lines = src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  const key = () => `${keyBase}.${k++}`;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = RE_FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const lang = fence[2] ?? "";
      const body: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const l = lines[i]!;
        if (l.trim().startsWith(marker[0]!.repeat(marker.length)) && l.trim().replace(new RegExp(`^${escapeRe(marker[0]!)}+`), "").trim() === "") {
          closed = true;
          i++;
          break;
        }
        body.push(l);
        i++;
      }
      out.push(<CodeBlock key={key()} code={body.join("\n")} lang={lang} open={!closed && streaming} />);
      continue;
    }

    const head = RE_HEAD.exec(line);
    if (head) {
      const level = Math.min(head[1]!.length, 4);
      const Tag = (`h${level + 2 > 6 ? 6 : level + 2}`) as "h3" | "h4" | "h5" | "h6";
      out.push(
        <Tag key={key()} className={`md-h md-h${level}`}>
          {inline(head[2] ?? "", names, `${keyBase}h${k}`)}
        </Tag>,
      );
      i++;
      continue;
    }

    if (RE_HR.test(line)) {
      out.push(<hr key={key()} className="md-hr" />);
      i++;
      continue;
    }

    if (RE_QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim() && RE_QUOTE.test(lines[i]!)) {
        body.push(lines[i]!.replace(RE_QUOTE, ""));
        i++;
      }
      const kb = key();
      out.push(
        <blockquote key={kb} className="md-quote">
          {blocks(body.join("\n"), names, kb, streaming)}
        </blockquote>,
      );
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1]!)) {
      const headCells = splitRow(line);
      const aligns = splitRow(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : undefined));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      const kb = key();
      out.push(
        <div key={kb} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headCells.map((c, ci) => (
                  <th key={ci} style={{ textAlign: aligns[ci] }}>
                    {inline(c, names, `${kb}h${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headCells.map((_, ci) => (
                    <td key={ci} style={{ textAlign: aligns[ci] }}>
                      {inline(r[ci] ?? "", names, `${kb}r${ri}c${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    const ul = RE_UL.exec(line);
    const ol = RE_OL.exec(line);
    if (ul || ol) {
      const ordered = !ul;
      const baseIndent = (ul ?? ol)![1]!.length;
      const start = ol ? Number(ol[2]) : 1;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        if (!l.trim()) {
          // 空行后如果还是同级列表项或缩进内容，就继续这个列表
          const nxt = lines[i + 1];
          if (nxt !== undefined && (/^\s+\S/.test(nxt) || (ordered ? RE_OL : RE_UL).test(nxt))) {
            items[items.length - 1]?.lines.push("");
            i++;
            continue;
          }
          break;
        }
        const mu = RE_UL.exec(l);
        const mo = RE_OL.exec(l);
        const m = ordered ? mo : mu;
        const ind = (mu ?? mo)?.[1]?.length ?? l.length - l.trimStart().length;
        if (m && ind <= baseIndent + 1) {
          let text = m[3] ?? "";
          const task = /^\[( |x|X)\]\s+/.exec(text);
          const item: ListItem = { lines: [] };
          if (task) {
            item.task = true;
            item.checked = task[1] !== " ";
            text = text.slice(task[0].length);
          }
          item.lines.push(text);
          items.push(item);
          i++;
          continue;
        }
        if ((mu || mo) && ind <= baseIndent) break; // 另一种列表
        const curIndent = l.length - l.trimStart().length;
        if (items.length && (curIndent > baseIndent || !isBlockStart(l, lines[i + 1]))) {
          items[items.length - 1]!.lines.push(curIndent > baseIndent ? l.slice(Math.min(curIndent, baseIndent + 2)) : l.trimStart());
          i++;
          continue;
        }
        break;
      }
      const kb = key();
      const children = items.map((it, ii) => {
        const first = it.lines[0] ?? "";
        const rest = it.lines.slice(1);
        const restHasBlock = rest.some((r, ri) => isBlockStart(r, rest[ri + 1]));
        return (
          <li key={ii} className={cx(it.task && "md-task")}>
            {it.task && <span className={cx("md-checkbox", it.checked && "on")}>{it.checked && <ICheck size={11} />}</span>}
            {restHasBlock ? (
              <>
                {inline(first, names, `${kb}-${ii}`)}
                {blocks(rest.join("\n"), names, `${kb}-${ii}b`, streaming)}
              </>
            ) : (
              inlineLines(it.lines.filter((x, xi) => xi === 0 || x.trim() !== ""), names, `${kb}-${ii}`)
            )}
          </li>
        );
      });
      out.push(
        ordered ? (
          <ol key={kb} className="md-list" start={start !== 1 ? start : undefined}>
            {children}
          </ol>
        ) : (
          <ul key={kb} className="md-list">
            {children}
          </ul>
        ),
      );
      continue;
    }

    // 段落
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && (para.length === 0 || !isBlockStart(lines[i]!, lines[i + 1]))) {
      para.push(lines[i]!);
      i++;
    }
    const kb = key();
    out.push(
      <p key={kb} className="md-p">
        {inlineLines(para, names, kb)}
      </p>,
    );
  }
  return out;
}

function MarkdownImpl({ text, names = [], streaming = false, className }: { text: string; names?: string[]; streaming?: boolean; className?: string }) {
  // 流式时把光标哨兵接在最后一个非空白字符后面
  const nodes = useMemo(() => blocks(streaming ? text.replace(/\s*$/, CARET) : text, names, "b", streaming), [text, names, streaming]);
  return <div className={cx("md", className)}>{nodes}</div>;
}

export const Markdown = memo(MarkdownImpl);

/** 只渲染行内格式（卡片标题、单行预览） */
export function InlineMd({ text, names = [] }: { text: string; names?: string[] }) {
  return <>{inline(text, names)}</>;
}

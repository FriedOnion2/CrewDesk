/** 只提供明确标为历史的二级章节供人确认。标题不明确、含约束或代码块时保留全文。 */
export function specPreview(source: string) {
  if (/```|~~~/u.test(source)) return { text: source, omitted: [] as string[] };
  const parts = source.split(/(?=^#{1,6}[ \t]+)/m);
  const omitted: string[] = [];
  const text = parts.map((part) => {
    const title = /^##[ \t]+(?:已完成进度|已完成任务|历史进度|历史记录|归档|过时记录|更新日志|Changelog)[ \t]*\r?\n/i.exec(part)?.[0];
    if (!title || part.length < 160 || /P0|必须|禁止|不允许|不能|应当|不得|不要|规则|约束|验收|决议|约定|安全|始终|\b(?:must|never|required|shall|do not)\b/i.test(part)) return part;
    omitted.push(part);
    return title + `（用户确认折叠了 ${part.length - title.length} 字历史。需要时调用 read_spec 读取项目原文。）\n`;
  }).join("");
  return { text, omitted };
}

/** 含约束、决议一类字眼的行：压缩后要留在 SPEC 里，挪进归档要说明理由 */
const RULE_LINE = /P0|必须|禁止|不允许|不能|应当|不得|不要|规则|约束|验收|决议|约定|安全|始终|\b(?:must|never|required|shall|do not)\b/i;

/** 比对用：去掉列表、标题、引用记号和多余空白，改了编号或缩进也认得出来 */
function normalizeLine(line: string): string {
  return line
    .replace(/^\s*(?:[#>*+-]+|\d+[.)、])\s*/u, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface SpecCompactionCheck {
  /** 原文里有、但新 SPEC 和归档里都找不到的行 */
  lost: string[];
  /** 含约束字眼或 ★ 标题的行：只进了归档，没留在新 SPEC 里 */
  rulesMoved: string[];
}

/**
 * 检查一次 SPEC 压缩有没有丢东西：原文每一行（去掉格式后）都要能在「新 SPEC + 这次归档」里找到，
 * 含约束字眼的行和 ★ 标题要留在新 SPEC 里。太短的行（分隔线、空标题）不查。
 */
export function checkSpecCompaction(source: string, next: string, archive: string): SpecCompactionCheck {
  const kept = next.split(/\r?\n/).map(normalizeLine).join("\n");
  const all = kept + "\n" + archive.split(/\r?\n/).map(normalizeLine).join("\n");
  const lost: string[] = [];
  const rulesMoved: string[] = [];
  const seen = new Set<string>();
  for (const raw of source.split(/\r?\n/)) {
    const line = normalizeLine(raw);
    if (line.length < 4 || /^[-=*_|:\s]+$/.test(line) || seen.has(line)) continue;
    seen.add(line);
    if (!all.includes(line)) lost.push(raw.trim());
    else if ((RULE_LINE.test(line) || (/^\s*#/.test(raw) && raw.includes("★"))) && !kept.includes(line)) rulesMoved.push(raw.trim());
  }
  return { lost, rulesMoved };
}

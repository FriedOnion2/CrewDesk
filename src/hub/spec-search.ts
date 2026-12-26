/** Literal search, with absolute UTF-16 offsets compatible with read_spec paging. */
export function specMatches(source: string, query: string, offset: number) {
  if (!query.trim()) throw new Error("请输入 SPEC 关键词");
  const matches: { start: number; text: string }[] = [];
  let hit = source.indexOf(query, offset);
  while (hit !== -1 && matches.length < 4) {
    let start = Math.max(0, hit - 120);
    let end = Math.min(source.length, hit + query.length + 120);
    if (start && /[\uDC00-\uDFFF]/.test(source[start]!)) start--;
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1]!)) end++;
    matches.push({ start, text: source.slice(start, end) });
    hit = source.indexOf(query, hit + 1);
  }
  return { matches, nextOffset: hit < 0 ? null : hit };
}

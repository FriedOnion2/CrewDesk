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

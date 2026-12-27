import { estimateTokens } from "../../shared/estimateTokens.js";
import { compactSpecs, type NeutralMessage, type ToolResult } from "./neutral.js";

function cost(m: NeutralMessage): number {
  if (m.role === "user") return estimateTokens(m.text) + 4;
  if (m.role === "assistant") return estimateTokens(m.text) + m.toolCalls.reduce((n, c) => n + estimateTokens(JSON.stringify(c.input)) + 8, 4);
  return m.results.reduce((n, r) => n + estimateTokens(r.content) + 8, 0);
}

/** Never save an orphan tool response, even when one turn exceeds the soft limit. */
export function retainedHistory(history: NeutralMessage[], limit: number): NeutralMessage[] {
  if (history.length <= limit) return history;
  const start = (m: NeutralMessage) => m.role === "user" && !!m.turnStart;
  const first = history.findIndex((m, i) => i >= history.length - limit && start(m));
  return history.slice(first >= 0 ? first : Math.max(0, history.findLastIndex(start)));
}

/** Project a request without overwriting the session used for later turns or resumption. */
export function contextView(history: NeutralMessage[], budget: number) {
  return project(history, budget, true);
}

function project(history: NeutralMessage[], budget: number, dedup: boolean): {
  messages: NeutralMessage[]; duplicates: number; shrunk: number; dropped: number;
} {
  const messages = compactSpecs(history).slice();
  const seen = new Map<string, Map<string, ToolResult>>();
  const anchors = new Set<ToolResult>();
  let duplicates = 0, shrunk = 0, dropped = 0;
  // Point forward: dropping an old prefix never removes the full result behind a reference.
  for (let i = messages.length - 1; dedup && i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "tool") continue;
    const results = m.results.map(r => {
      if (r.isError || r.content.length < 512) return r;
      let outputs = seen.get(r.name);
      if (!outputs) seen.set(r.name, outputs = new Map());
      const copy = outputs.get(r.content);
      if (!copy || copy.id === r.id || copy.id.length > 128) return r;
      anchors.add(copy);
      duplicates++;
      return { ...r, content: "（结果与后续同名工具调用 " + copy.id + " 逐字相同，见该次完整结果。）" };
    });
    for (const r of m.results) {
      const outputs = seen.get(r.name);
      if (outputs && !r.isError && r.content.length >= 512 && !outputs.has(r.content)) outputs.set(r.content, r);
    }
    messages[i] = { ...m, results };
  }

  let total = messages.reduce((n, m) => n + cost(m), 0);
  const compact = (keep: number, chars: number, start: number) => {
    const indices = messages.flatMap((m, i) => i >= start && m.role === "tool" ? [i] : []);
    for (const i of indices.slice(0, -keep)) {
      if (total <= budget) break;
      const m = messages[i]!;
      if (m.role !== "tool") continue;
      const results = m.results.map(r => {
        if (total <= budget || r.content.length <= chars || anchors.has(r)) return r;
        shrunk++;
        const head = Math.floor(chars * 0.75);
        const content = r.content.slice(0, head) + "\n…（上下文节选，保留首尾）…\n" + r.content.slice(head - chars);
        total += estimateTokens(content) - estimateTokens(r.content);
        return { ...r, content };
      });
      messages[i] = { ...m, results };
    }
  };
  if (total > budget) compact(6, 600, 0);
  const starts = messages.flatMap((m, i) => m.role === "user" && m.turnStart ? [i] : []);
  let cut = 0;
  for (const next of starts.slice(1)) {
    if (total <= budget) break;
    for (; cut < next; cut++) total -= cost(messages[cut]!);
    dropped++;
  }
  if (total > budget) compact(2, 2000, starts.at(-1) ?? 0);
  // An oversized anchor can otherwise keep the request over budget. Reproject
  // without references so an excerpt is never described as a complete copy.
  if (total > budget && duplicates) return project(history, budget, false);
  if (cut) {
    messages.splice(0, cut);
    const first = messages[0];
    if (first?.role === "user") {
      const notice = "（更早的对话已省略以节省上下文）\n\n";
      messages[0] = { ...first, text: notice + first.text,
        specSpan: first.specSpan && { ...first.specSpan, start: first.specSpan.start + notice.length } };
    }
  }
  return { messages, duplicates, dropped, shrunk };
}

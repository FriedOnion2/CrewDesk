// 成员正在写的群消息：模型把 post_message 的参数一点点吐出来时，从半截 JSON 里读出正文，界面上边写边显示。

/** 会发进群、值得边写边显示的群聊工具，以及正文在哪个参数里 */
const DRAFT_FIELD: Record<string, string> = {
  post_message: "text",
  conclude_discussion: "conclusion",
};

/** 工具名（可能带 mcp__group__ 之类的前缀）是不是要边写边显示的群聊工具；是就返回正文所在的参数名 */
export function draftFieldOf(toolName: string): string | undefined {
  const bare = toolName.replace(/^mcp__[^_]+__/, "");
  return DRAFT_FIELD[bare];
}

/**
 * 从可能没写完的 JSON 对象里取顶层某个字符串字段，没写完的字符串也照样读出已有部分。
 * 例：partialStringField('{"text": "你好\\n我在', "text") === "你好\n我在"
 * 字段还没出现、或者不是字符串时返回 undefined。
 */
export function partialStringField(json: string, key: string): string | undefined {
  let i = 0;
  const n = json.length;
  const ws = () => {
    while (i < n && /\s/.test(json[i]!)) i++;
  };
  /** 读一个字符串（i 指向开头的引号）；done=false 表示到结尾还没闭合 */
  const str = (): { s: string; done: boolean } => {
    let s = "";
    i++;
    while (i < n) {
      const c = json[i]!;
      if (c === '"') {
        i++;
        return { s, done: true };
      }
      if (c !== "\\") {
        s += c;
        i++;
        continue;
      }
      if (i + 1 >= n) break; // 转义写了一半
      const e = json[i + 1]!;
      if (e === "u") {
        const hex = json.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) break; // \u 写了一半
        s += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      s += ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e;
      i += 2;
    }
    i = n;
    return { s, done: false };
  };
  /** 跳过一个值（对象、数组、字符串或标量）；没写完就跳到结尾 */
  const skip = (): void => {
    ws();
    if (json[i] === '"') {
      str();
      return;
    }
    if (json[i] === "{" || json[i] === "[") {
      let depth = 0;
      while (i < n) {
        const c = json[i]!;
        if (c === '"') {
          str();
          continue;
        }
        if (c === "{" || c === "[") depth++;
        else if (c === "}" || c === "]") {
          depth--;
          if (depth === 0) {
            i++;
            return;
          }
        }
        i++;
      }
      return;
    }
    while (i < n && !/[,}\]]/.test(json[i]!)) i++;
  };

  ws();
  if (json[i] !== "{") return undefined;
  i++;
  while (i < n) {
    ws();
    if (json[i] === "}") return undefined;
    if (json[i] === ",") {
      i++;
      continue;
    }
    if (json[i] !== '"') return undefined;
    const k = str();
    if (!k.done) return undefined;
    ws();
    if (json[i] !== ":") return undefined;
    i++;
    ws();
    if (i >= n) return undefined;
    if (k.s === key) return json[i] === '"' ? str().s : undefined;
    skip();
  }
  return undefined;
}

/**
 * 每个正在写的工具调用一份：攒参数片段，正文变了才返回新的正文。
 * 适配器在收到工具参数片段时调用，返回值不是 undefined 就发一个 draft 事件。
 */
export class DraftTracker {
  private calls = new Map<string, { field: string; json: string; last?: string }>();

  /** 开始一个工具调用；不是要显示的群聊工具就忽略 */
  start(key: string, toolName: string): void {
    const field = draftFieldOf(toolName);
    if (field) this.calls.set(key, { field, json: "" });
  }

  /** 收到一段参数；正文有变化时返回最新的完整正文 */
  push(key: string, chunk: string): string | undefined {
    const c = this.calls.get(key);
    if (!c) return undefined;
    c.json += chunk;
    const text = partialStringField(c.json, c.field);
    if (text === undefined || text === c.last) return undefined;
    c.last = text;
    return text;
  }

  clear(): void {
    this.calls.clear();
  }
}

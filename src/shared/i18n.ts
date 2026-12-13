// 界面语言：中文（默认）或英文。文字就地写成 tr("中文", "English")，按当前语言取一个。
//
// 界面进程：语言存在 localStorage 里，模块一加载就读到，模块顶层的常量表也能直接用 tr；切换后整页重载。
// 主进程：启动时按 ui.json 调 setLang，Hub 在群里发的通知、系统对话框跟着变。
// 发给成员的提示、工具说明和工具返回一律保持中文，不经过 tr。

export type Lang = "zh" | "en";
export const LANGS: readonly Lang[] = ["zh", "en"];
export const LANG_KEY = "aiwg-lang";

export function isLang(v: unknown): v is Lang {
  return v === "zh" || v === "en";
}

function initial(): Lang {
  try {
    const v = (globalThis as { localStorage?: Storage }).localStorage?.getItem(LANG_KEY);
    return isLang(v) ? v : "zh";
  } catch {
    return "zh";
  }
}

let current: Lang = initial();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  current = lang;
}

/** 按当前语言取一句：tr("你好", "Hello") */
export function tr(zh: string, en: string): string {
  return current === "en" ? en : zh;
}

/** 日期、数字格式用的区域 */
export function locale(): string {
  return current === "en" ? "en-US" : "zh-CN";
}

/** 英文复数：plural(3, "file") → "3 files" */
export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? word : many}`;
}

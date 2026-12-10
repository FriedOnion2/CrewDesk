// 群消息里哪些文字像文件路径：只是候选，真的变成可点的链接之前还要问 Hub 文件在不在。

/** 行内代码整段像路径：`src/a.ts`、`C:\x\y.md`、`./out/`、`SPEC.md`、`a.ts:42` */
const CODE_PATH = /^(?!-)(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\\/])?[^\s"'`<>|*?(){}[\]$,;=]+$/;
const LINE_SUFFIX = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/;
const EXT = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;

export function codeLooksLikePath(s: string): boolean {
  if (s.length < 2 || s.length > 300 || s.includes("://") || !CODE_PATH.test(s)) return false;
  const core = s.replace(LINE_SUFFIX, "");
  // 带目录分隔符的（文件或文件夹）都算；光一个文件名要有扩展名
  if (/[\\/]/.test(core)) return /[\w.-][\\/]?$/.test(core);
  return EXT.test(core) && !/^\.+[A-Za-z0-9]*$/.test(core);
}

/**
 * 正文里不在反引号里的路径：要求至少有一级目录、并以扩展名结尾（`src/auth/session.ts`、`C:\proj\a.md:12`），
 * 免得把「Node.js」「v0.1.9」这类词当成文件。给行内正则用的源码片段，捕获组名 path。
 */
export const BARE_PATH_SOURCE =
  "(?<path>(?<![\\w./\\\\:@-])(?:[A-Za-z]:[\\\\/]|\\.{1,2}[\\\\/]|[\\\\/])?(?:[\\w.@-]+[\\\\/])+[\\w@-][\\w.@-]*\\.[A-Za-z][A-Za-z0-9]{0,7}(?::\\d+(?::\\d+)?)?(?![\\w/\\\\]))";

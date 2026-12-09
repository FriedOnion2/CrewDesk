// 判断一次工具调用是不是「只看不改」：出错后这一轮能不能安全地从头重跑（SPEC P2-10）。
// 宁可判严：认不出来的一律当成有副作用，不自动重跑。

/** 只读的文件 / 搜索类工具（各家 CLI 的名字） */
const READ_TOOL =
  /^(read|read_?file|read_?many_?files|view|view_?file|cat|open|grep|glob|ls|list|list_?dir(ectory)?|list_?files|search|search_?files|find|find_?files|web_?fetch|web_?search|fetch|todo_?read|todo_?write|update_?plan|think|notebook_?read|get_\w+|read_\w+|list_\w+|search_\w+)$/i;

/** 跑命令的工具 */
const SHELL_TOOL = /^(bash|shell|powershell|cmd|exec|exec_?command|run_?command|run_?shell_?command|command_?execution|local_?shell|terminal)$/i;

/** 只读的命令（第一个词） */
const READ_CMD = new Set(
  [
    "ls", "dir", "cat", "type", "head", "tail", "less", "more", "grep", "rg", "findstr", "wc", "echo", "pwd", "cd", "which", "where", "whoami",
    "hostname", "date", "uname", "env", "printenv", "file", "stat", "du", "df", "tree", "sort", "uniq", "cut", "diff", "jq", "realpath", "basename", "dirname",
    "systeminfo", "ipconfig", "tasklist", "ver", "nslookup", "ping",
    "get-childitem", "get-content", "get-item", "get-itemproperty", "get-itempropertyvalue", "get-location", "get-process", "get-service", "get-date",
    "get-command", "get-ciminstance", "get-wmiobject", "get-winevent", "get-eventlog", "get-filehash", "get-acl", "get-timezone", "get-computerinfo",
    "get-netadapter", "get-netipaddress", "get-psdrive", "get-host", "get-module", "get-help", "get-member", "get-variable",
    "select-object", "select-string", "where-object", "foreach-object", "sort-object", "measure-object", "format-table", "format-list", "format-wide",
    "out-string", "out-host", "convertto-json", "convertfrom-json", "group-object", "test-path", "resolve-path", "split-path", "join-path", "write-output", "write-host",
    "gci", "gc", "gi", "gp", "sls", "select", "where", "foreach", "%", "?", "sort", "measure", "ft", "fl",
  ].map((s) => s.toLowerCase()),
);

/** 带子命令才算只读的程序 */
const READ_SUB: Record<string, RegExp> = {
  git: /^(status|log|diff|show|branch|rev-parse|ls-files|ls-tree|blame|describe|remote|config\s+--get|tag\s*$|cat-file|shortlog|reflog\s*$)/i,
  npm: /^(ls|list|view|outdated|config\s+get|-v|--version)\b/i,
  node: /^(-v|--version|-e\s|--eval\s|-p\s|--print\s)/i,
  python: /^(-V|--version)\b/i,
  reg: /^query\b/i,
  w32tm: /^\/(query|tz|stripchart)\b/i,
  bcdedit: /^\/enum\b/i,
  sc: /^(query|qc)\b/i,
  netsh: /^\S+\s+show\b/i,
  wmic: /\bget\b/i,
  tsc: /--noEmit\b/i,
  timedatectl: /^(status|show)?\s*$/i,
};

/** 出现在命令任何位置都算有副作用的 PowerShell 动词 */
const MUTATING_ANYWHERE =
  /\b(set|new|remove|add|clear|move|copy|rename|start|stop|restart|invoke|export|import|install|uninstall|enable|disable|register|unregister|update|send|expand|compress|mount|dismount|reset|restore|unblock|grant|revoke|publish|save|sync|edit|suspend|resume|out|tee|write)-(?!output\b|host\b|string\b)[a-z]+/i;
/** 脚本块里常见的改东西的别名 */
const MUTATING_ALIAS = /(^|[\s;{(|])(rm|del|erase|rd|rmdir|mv|move|cp|copy|ren|rename|ni|mkdir|md|kill|iex|saps|spps|touch|chmod|chown|ln|tee|truncate|dd|sed\s+-i)(\s|$)/i;
const MUTATING_DOTNET = /::(write|delete|move|copy|create|append|set|replace|open)|\.(delete|moveto|copyto|create|write\w*|set\w*|kill|start|stop)\s*\(/i;

/** 把输出丢掉或合到标准输出的重定向不算写文件 */
const HARMLESS_REDIRECT = /\d?>\s*(\$null|\/dev\/null|nul\b|&\d)/gi;

/** 一条命令是不是只读 */
export function isReadOnlyCommand(command: string): boolean {
  const cmd = command.replace(HARMLESS_REDIRECT, " ").trim();
  if (!cmd) return true;
  // 写文件的重定向、命令替换、后台运行：不判断，算有副作用
  if (/>|`|\$\(|(^|[^&])&(?!&)/.test(cmd)) return false;
  // 管道和脚本块（ForEach-Object { … }）里藏着改东西的命令或 .NET 方法
  if (MUTATING_ANYWHERE.test(cmd) || MUTATING_ALIAS.test(cmd) || MUTATING_DOTNET.test(cmd)) return false;
  const parts = cmd.split(/&&|\|\||;|\||\n/).map((s) => s.trim()).filter(Boolean);
  return parts.every((p) => {
    const words = p.replace(/^[({\s]+/, "").split(/\s+/);
    let first = (words[0] ?? "").replace(/^["']|["']$/g, "").toLowerCase();
    first = first.replace(/^.*[\\/]/, "").replace(/\.exe$/, "");
    if (READ_CMD.has(first)) return true;
    const sub = READ_SUB[first];
    return !!sub && sub.test(words.slice(1).join(" "));
  });
}

/** 一次工具调用是不是只读（拿不准就算不是） */
export function isReadOnlyToolCall(name: string, input: unknown): boolean {
  const n = name.replace(/^mcp__[^_]+__/, "").trim();
  if (READ_TOOL.test(n)) return true;
  if (SHELL_TOOL.test(n)) {
    const i = (input ?? {}) as Record<string, unknown>;
    const c = i.command ?? i.cmd ?? i.script;
    const text = Array.isArray(c) ? c.map(String).join(" ") : typeof c === "string" ? c : "";
    // codex 的命令常包一层 powershell -Command "…" / bash -lc '…'
    const inner = text.match(/^\s*(?:\S*[\\/])?(?:powershell|pwsh|bash|sh|cmd)(?:\.exe)?\s+(?:-\S+\s+)*(?:-c|-lc|-command|\/c)\s+(["']?)([\s\S]*)\1\s*$/i);
    return !!text && isReadOnlyCommand(inner ? inner[2]! : text);
  }
  return false;
}

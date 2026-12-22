/** 粗估 token：ASCII 4 个字符算 1 个，其他（中文等）1 个字符算 1 个 */
export function estimateTokens(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) < 128 ? 0.25 : 1;
  return Math.ceil(n);
}

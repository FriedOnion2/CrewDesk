import { lstat } from "node:fs/promises";
import { join } from "node:path";

// Only a relative marker in the shared project. Never read its contents or run a command.
export function markerParts(file: string): string[] {
  const parts = file.split(/[\\/]/);
  if (file.length > 500 || parts.length > 30 || parts.some(part =>
    !part || /[. ]$|[:\0]/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
    throw new Error("untilFile 必须是项目根目录下的相对文件路径");
  }
  return parts;
}

export async function markerReady(root: string, file: string): Promise<boolean> {
  try {
    let path = root;
    const parts = markerParts(file);
    for (const [index, part] of parts.entries()) {
      path = join(path, part);
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) return false;
      if (index === parts.length - 1) return stat.isFile();
      if (!stat.isDirectory()) return false;
    }
  } catch { /* The deadline still applies if the folder is unavailable. */ }
  return false;
}

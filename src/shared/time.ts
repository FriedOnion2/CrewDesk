import { tr } from "./i18n.js";

// 群的工作时区：机器在哪个时区跑不要紧，群里说的钟点、⏰ 约定和唤醒提示里的「现在」都按这个时区。

/** 设置里给的常用时区；也可以填别的 IANA 名字。label 按当前界面语言取 */
export const WORK_TIME_ZONES: { id: string; zh: string; en: string; readonly label: string }[] = ([
  ["Asia/Shanghai", "北京时间", "Beijing time"],
  ["Asia/Hong_Kong", "香港时间", "Hong Kong time"],
  ["Asia/Taipei", "台北时间", "Taipei time"],
  ["Asia/Tokyo", "东京时间", "Tokyo time"],
  ["Asia/Singapore", "新加坡时间", "Singapore time"],
  ["Australia/Brisbane", "布里斯班时间", "Brisbane time"],
  ["Australia/Sydney", "悉尼时间", "Sydney time"],
  ["Europe/London", "伦敦时间", "London time"],
  ["America/New_York", "纽约时间", "New York time"],
  ["America/Los_Angeles", "洛杉矶时间", "Los Angeles time"],
  ["UTC", "UTC", "UTC"],
] as const).map(([id, zh, en]) => ({ id, zh, en, get label() { return tr(zh, en); } }));

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** 时区的叫法：常用的按界面语言给名字，其余用 IANA 名字。zh：发给成员的提示固定用中文 */
export function zoneLabel(tz: string, zh = false): string {
  const z = WORK_TIME_ZONES.find((x) => x.id === tz);
  return z ? (zh ? z.zh : z.label) : tz;
}

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

/** 某个时刻在某时区的年月日时分秒；不给时区用本机 */
export function zonedParts(ms: number, tz?: string): Parts {
  if (!tz) {
    const d = new Date(ms);
    return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
  }
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  const get = (type: string) => Number(f.formatToParts(new Date(ms)).find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 某时刻在该时区相对 UTC 的偏移，如 +08:00 */
export function utcOffset(ms: number, tz?: string): string {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  const min = Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
  const a = Math.abs(min);
  return `${min < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** 群里显示的钟点：和 now 同一天（按该时区算）只写 HH:MM，别的天带上 M/D */
export function clock(ms: number, tz?: string, now = Date.now()): string {
  const p = zonedParts(ms, tz);
  const n = zonedParts(now, tz);
  const t = `${pad(p.h)}:${pad(p.mi)}`;
  return p.y === n.y && p.mo === n.mo && p.d === n.d ? t : `${p.mo}/${p.d} ${t}`;
}

/** 完整的日期时间：2026-12-14 16:56 */
export function dateTime(ms: number, tz?: string): string {
  const p = zonedParts(ms, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}`;
}

/** 唤醒提示里的「现在」：设了工作时区才给，顺带写本机时间，免得成员自己换算 */
export function nowLine(tz: string | undefined, now = Date.now()): string | undefined {
  if (!tz) return undefined;
  const name = zoneLabel(tz, true);
  const local = utcOffset(now, undefined);
  const work = utcOffset(now, tz);
  const machine = local === work ? "本机也是这个时区" : `本机 ${clock(now, undefined, now)}（UTC${local}）`;
  return `${name} ${dateTime(now, tz)}（UTC${work}）；${machine}。群里说时间、约时间一律用${name}，命令输出里的本机时间先换算再说。`;
}

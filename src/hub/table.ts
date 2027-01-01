import {classify} from "./volcano-stats.js";
import { parse } from "csv-parse/sync";
import { Decimal } from "decimal.js";
import { createHash } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import { confined } from "./assets.js";

const Num = Decimal.clone({ precision: 100 });
const ops = ["计数", "总和", "平均值", "最小值", "最大值"] as const;
type Metric = (typeof ops)[number];
export type Plan = {
  path: string;
  field: string;
  group?: string;
  where?: [string, string];
  metric: Metric | "统计";
  volcano?:{strict:boolean;fold:number;alpha:number};
  scalar: boolean;
  exportCSV: boolean;
};
export function tablePlan(text: string): Plan | undefined {
  if (text.length > 440 || /[\r\n@]/.test(text)) return;
  const v=/^核对火山图\s+([\p{L}\p{N}_.()/-]{1,220}\.[ct]sv)\s+\|log2FC\|\s*(>=|≥|>)\s*(\d*\.?\d+)\s+padj\s*<\s*(\d*\.?\d+)$/iu.exec(text.trim());
  if(v&&!v[1]!.split("/").some(x=>!x||x.startsWith(".")))return {
    path:v[1]!,field:"log2FC",metric:"统计",scalar:false,exportCSV:false,
    volcano:{strict:v[2]===">",fold:Number(v[3]),alpha:Number(v[4])}
  };
  const normalized = text
    .trim()
    .replace(
      /^(?:请|帮我)?汇总\s*([^，,]+?\.[ct]sv)[，,]\s*按\s*([\p{L}\p{N}_-]+)\s*分组[，,]\s*统计\s*([\p{L}\p{N}_-]+)(?=[，,。.]|$)/iu,
      "统计 $1 按 $2 分组 $3 统计",
    );
  const m =
    /^(?:(?:文件|数据|表格)已更新[，,]\s*)?(?:请|帮我)?(?:按(?:最新|当前)文件)?(?:统计|计算|汇总)\s*([\p{L}\p{N}_.()/-]{1,220}\.(?:csv|tsv))\s*(?:按\s*([\p{L}\p{N}_-]{1,64})\s*分组)?\s*(?:的)?\s*([\p{L}\p{N}_-]{1,64}?)\s*(?:的)?(计数|总和|平均值|最小值|最大值|统计)(?:[，,]\s*(?:条件|筛选)\s*([\p{L}\p{N}_-]{1,64})\s*=\s*([\p{L}\p{N}_.-]{1,80}))?(?:[，,]\s*(只输出数值|导出\s*CSV))?[。.]?$/iu.exec(
      normalized,
    );
  if (
    !m ||
    m[1]!.split("/").some((v) => !v || v.startsWith(".")) ||
    (m[7] === "只输出数值" && (m[2] || m[4] === "统计"))
  )
    return;
  return {
    path: m[1]!,
    field: m[3]!,
    group: m[2],
    metric: m[4] as Plan["metric"],
    where: m[5] ? [m[5], m[6]!] : undefined,
    scalar: m[7] === "只输出数值",
    exportCSV: !!m[7]?.startsWith("导出"),
  };
}
type Stats = { count: number; sum: Decimal; min: Decimal; max: Decimal };
type Result = {
  version: string;
  rows: number;
  columns: string[];
  values: string[][];
};
type Table = {
  version: string;
  header: string[];
  data: string[][];
  results: Map<string, Result>;
};
function summarize(table: Table, q: Plan) {
  if(q.volcano){
    const {fold,alpha,strict}=q.volcano;
    const key=JSON.stringify(["volcano",strict,fold,alpha]);
    const found=table.results.get(key);
    if(found)return structuredClone(found);
    const {counts,quality,missing,zeros}=classify(table.header.map(v=>v.trim().toLowerCase()),table.data,fold,alpha,strict);
    const result={version:table.version,rows:table.data.length,
      columns:["|log2FC|","padj","Up","Down","Other","缺失","零值","direction不符","未识别方向","可疑引号"],
      values:[[(strict?">":"≥")+fold,"<"+alpha,counts[2],counts[1],counts[0],missing,zeros,
        quality.hasDirection?quality.mismatches:"未提供",quality.hasDirection?quality.unrecognized:"未提供",quality.quoted].map(String)]};
    if(table.results.size>=8)table.results.clear();
    table.results.set(key,result);
    return structuredClone(result);
  }
  const key = JSON.stringify([q.field, q.group, q.where]);
  let result = table.results.get(key);
  if (!result) {
    const col = (s: string) => {
      const n = table.header.indexOf(s);
      if (n < 0) throw Error("列不存在");
      return n;
    };
    const field = col(q.field),
      by = q.group ? col(q.group) : -1,
      filter = q.where ? col(q.where[0]) : -1;
    const groups = new Map<string, Stats>();
    let rows = 0;
    for (const row of table.data) {
      if (q.where && row[filter] !== q.where[1]) continue;
      const label = by < 0 ? "" : row[by]!;
      if (
        by >= 0 &&
        (!label.trim() || label.length > 120 || /[\p{Cc}\p{Cf}]/u.test(label))
      )
        throw Error("分组值无效");
      const raw = row[field]!.trim();
      if (
        raw.length > 36 ||
        !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,2})?$/i.test(raw)
      )
        throw Error("有缺失或非数值");
      const x = new Num(raw);
      if (Math.abs(x.e) > 30) throw Error("数值过大或过小");
      let a = groups.get(label);
      if (!a) {
        if (groups.size >= 1000) throw Error("分组超过上限");
        groups.set(label, (a = { count: 0, sum: new Num(0), min: x, max: x }));
      }
      a.count++;
      rows++;
      a.sum = a.sum.plus(x);
      if (x.lt(a.min)) a.min = x;
      if (x.gt(a.max)) a.max = x;
    }
    if (!rows) throw Error("没有匹配行");
    result = {
      version: table.version,
      rows,
      columns: [...(q.group ? [q.group] : []), ...ops],
      values: [...groups].map(([g, a]) => [
        ...(q.group ? [g] : []),
        String(a.count),
        a.sum.toFixed(),
        a.sum.div(a.count).toSignificantDigits(16).toFixed(),
        a.min.toFixed(),
        a.max.toFixed(),
      ]),
    };
    if (table.results.size >= 8) table.results.clear();
    table.results.set(key, result);
  }
  const indices =
    q.metric === "统计"
      ? result.columns.map((_, i) => i)
      : [...(q.group ? [0] : []), ops.indexOf(q.metric) + (q.group ? 1 : 0)];
  return {
    ...result,
    columns: indices.map((i) => result.columns[i]!),
    values: result.values.map((row) => indices.map((i) => row[i]!)),
  };
}
export function tableCSV(result: Result) {
  const quote = (v: string) =>
    '"' +
    (/^\s*[=+@-]/.test(v) && !/^-\d+(\.\d+)?$/.test(v) ? "'" : "") +
    v.replaceAll('"', '""') +
    '"';
  return (
    "\uFEFF" +
    [result.columns, ...result.values]
      .map((row) => row.map(quote).join(","))
      .join("\r\n") +
    "\r\n"
  );
}
export class TableEngine {
  private cache = new Map<string, Promise<Table>>();
  reads = 0;
  async run(scope: string, dir: string, q: Plan) {
    const root = await realpath(dir);
    const file = await confined(root, q.path);
    const stat = async () => {
      const s = await lstat(file, { bigint: true });
      if (
        !s.isFile() ||
        s.nlink !== 1n ||
        !s.size ||
        s.size > 4n * 1024n * 1024n
      )
        throw Error("需不超过 4 MiB 的普通文件");
      return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
    };
    const before = await stat();
    const key = JSON.stringify([scope, file, before]);
    let job = this.cache.get(key);
    if (!job) {
      if (this.cache.size >= 6)
        this.cache.delete(this.cache.keys().next().value!);
      job = (async (): Promise<Table> => {
        const fd = await open(file, "r");
        try {
          const s = await fd.stat({ bigint: true });
          if (
            [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":") !== before ||
            s.nlink !== 1n
          )
            throw Error("输入已替换");
          const buf = Buffer.alloc(Number(s.size));
          let pos = 0;
          while (pos < buf.length) {
            const n = await fd.read(buf, pos, buf.length - pos, pos);
            if (!n.bytesRead) throw Error("文件截断");
            pos += n.bytesRead;
          }
          this.reads++;
          const text = new TextDecoder("utf8", { fatal: true }).decode(buf);
          if (
            text.includes("\0") ||
            text.split(/[\n,\t]/, 220001).length > 220000
          )
            throw Error("表格过大或编码错误");
          const data: string[][] = parse(text, {
            delimiter: /\.tsv$/i.test(q.path) ? "\t" : ",",
            bom: true,
            skip_empty_lines: true,
            max_record_size: 131072,
          });
          const header = data.shift();
          if (
            !header ||
            header.some((x) => !x.trim()) ||
            new Set(header).size !== header.length ||
            header.length > 512 ||
            data.length > 50000
          )
            throw Error("表头或行数异常");
          return {
            header,
            data,
            version: createHash("sha256").update(buf).digest("hex"),
            results: new Map(),
          };
        } finally {
          await fd.close();
        }
      })();
      this.cache.set(key, job);
    }
    let t: Table;
    try {
      t = await job;
      if ((await confined(root, q.path)) !== file || (await stat()) !== before)
        throw Error("读取期间文件变化");
    } catch (e) {
      this.cache.delete(key);
      throw e;
    }
    return summarize(t, q);
  }
}

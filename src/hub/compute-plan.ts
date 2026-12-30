import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, join, resolve, isAbsolute } from "node:path";
import { readFile, realpath, lstat, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { confined } from "./assets.js";
import type { Background } from "./background.js";
import { computeWorker } from "./compute-worker.js";

const part = z
  .string()
  .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}._-]{0,95}$/u)
  .refine(
    (x) => !x.endsWith(".") && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(x),
  );
const path = z
  .string()
  .max(240)
  .refine((x) => x.split("/").every((p) => part.safeParse(p).success));
const schema = z
  .object({
    steps: z
      .array(
        z
          .object({
            id: part,
            script: path,
            exe: z.string().max(500).optional(),
            inputs: z.array(path).max(24),
            outputs: z.array(part).min(1).max(16),
            needs: z.array(part).max(16).default([]),
            args: z
              .array(
                z
                  .string()
                  .max(300)
                  .regex(/^[^\p{C}]*$/u),
              )
              .max(20)
              .default([]),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();
export function orderSteps(value: unknown, target?: string) {
  const { steps } = schema.parse(value),
    producers = new Map<string, string>(),
    ids = new Set<string>(),
    names = new Map<string, string>();
  for (const step of steps) {
    if (ids.has(step.id.toLowerCase())) throw Error("重复步骤名");
    ids.add(step.id.toLowerCase());
    for (const out of step.outputs) {
      if (producers.has(out)) throw Error("重复输出 " + out);
      producers.set(out, step.id);
    }
    for (const item of [step.script, ...step.inputs, ...step.outputs]) {
      const name = basename(item),
        k = name.toLowerCase();
      if (names.has(k) && names.get(k) !== item)
        throw Error("输入输出重名 " + item);
      names.set(k, item);
    }
  }
  for (const step of steps) {
    if (producers.has(step.script) || step.inputs.includes(step.script))
      throw Error("脚本不能来自计算结果或作为普通输入");
    step.needs = [
      ...new Set([
        ...step.needs,
        ...step.inputs.flatMap((x) => producers.get(x) ?? []),
      ]),
    ];
    if (new Set(step.inputs).size !== step.inputs.length)
      throw Error("重复输入");
  }
  const done = new Set<string>(),
    ordered: typeof steps = [];
  while (ordered.length < steps.length) {
    const next = steps.find(
      (s) => !done.has(s.id) && s.needs.every((k) => done.has(k)),
    );
    if (!next) throw Error("依赖成环或缺少步骤");
    done.add(next.id);
    ordered.push(next);
  }
  if (!target) return ordered;
  const producer = producers.get(target);
  if (!producer) throw Error("没有步骤声明该成果");
  const required = new Set([producer]);
  for (const s of [...ordered].reverse())
    if (required.has(s.id)) for (const n of s.needs) required.add(n);
  return ordered.filter((s) => required.has(s.id));
}
const sha = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
async function load(root: string, p: string, max: number) {
  const f = await confined(root, p),
    s = await lstat(f);
  if (!s.isFile() || s.nlink !== 1 || s.size > max)
    throw Error("文件不符合限制 " + p);
  const data = await readFile(f);
  if (data.length !== s.size) throw Error("文件已变化");
  return data;
}
export async function requestPlan(opts: {
  root: string;
  file: string;
  target?: string;
  groupId: string;
  topicId: string;
  memberId?: string;
  dir: string;
  minutes: number;
  background: Background;
  valid: () => boolean;
  confirm?: (s: string) => Promise<boolean>;
}) {
  const { file, groupId, topicId, memberId, minutes, background, valid } = opts;
  if (
    !valid() ||
    !path.safeParse(file).success ||
    !file.endsWith(".json") ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 720
  )
    throw Error("计划路径、话题或时限无效");
  const root = await realpath(opts.root);
  const plan = orderSteps(
    JSON.parse(
      (await load(root, file, 65536)).toString("utf8").replace(/^\uFEFF/, ""),
    ),
    opts.target,
  );
  const key = sha(JSON.stringify([groupId, topicId, root, file])),
    title = "计算计划 " + key.slice(0, 12);
  const pending = () =>
    background.list(groupId).some((j) => !j.ended && j.title === title);
  if (pending()) throw Error("计划正在运行");
  const binaries = new Map<string, string>();
  const scripts = new Map<string, Buffer>(),
    steps = [];
  for (const s of plan) {
    const node = s.script.endsWith(".cjs");
    const exe = node ? process.execPath : s.exe;
    if (
      !exe ||
      (node && s.exe) ||
      !isAbsolute(exe) ||
      (!node &&
        !(
          (s.script.endsWith(".py") &&
            /^python(3(\.\d+)?)?(\.exe)?$/i.test(basename(exe))) ||
          (/\.R$/i.test(s.script) && /^Rscript(\.exe)?$/i.test(basename(exe)))
        ))
    )
      throw Error("需要 .cjs 或明确指定 Python/Rscript 绝对路径");
    const script = await load(root, s.script, 524288);
    scripts.set(s.script, script);
    const runtime = await realpath(exe);
    if (!(await lstat(runtime)).isFile()) throw Error("解释器无效");
    if (!binaries.has(runtime)) {
      const h = createHash("sha256");
      for await (const chunk of createReadStream(runtime)) h.update(chunk);
      binaries.set(runtime, h.digest("hex"));
    }
    steps.push({
      ...s,
      exe: runtime,
      node,
      binary: binaries.get(runtime)!,
      sha: sha(script),
    });
  }
  const outputs = new Set(steps.flatMap((s) => s.outputs));
  const inputs = [
    ...new Set(steps.flatMap((s) => s.inputs).filter((p) => !outputs.has(p))),
  ];
  for (const p of inputs) await confined(root, p);
  const base = join(resolve(opts.dir), key),
    run = join(base, randomUUID());
  const details = JSON.stringify(
    { root, file, target: opts.target, minutes, run, steps },
    null,
    2,
  );
  if (details.length > 12000) throw Error("审批明细太长，请拆分计划");
  if (
    !(await opts.confirm?.(
      "以本机权限运行整组脚本，无沙箱。请先检查脚本，可能访问其他文件或网络。复用通过校验的成功步骤，其余重新执行。\n" +
        details,
    ))
  )
    throw Error("未批准，未启动");
  if (!valid() || pending() || (await realpath(opts.root)) !== root)
    throw Error("状态已变化");
  await mkdir(run, { recursive: true });
  for (const s of steps) {
    if (sha(await load(root, s.script, 524288)) !== s.sha)
      throw Error("脚本已变化，请重新申请");
    await writeFile(join(run, s.id + ".source"), scripts.get(s.script)!, {
      flag: "wx",
    });
  }
  const payload = JSON.stringify({ steps, root, inputs });
  await writeFile(join(run, "plan.json"), payload, { flag: "wx" });
  if (!valid() || pending()) throw Error("计划已失效");
  const id = background.launch(
    groupId,
    run,
    {
      topicId,
      memberId,
      title,
      note: "计算目录 " + run,
      exe: process.execPath,
      args: ["-e", computeWorker, sha(payload)],
      minutes,
    },
    true,
  );
  return { id, run };
}

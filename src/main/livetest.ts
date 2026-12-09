// 真人对话自检（设置了 AIWG_SELFTEST_OUT 和 AIWG_SELFTEST_LIVE=1 时运行）：
// 用本机真的 Claude Code、Codex、Antigravity 建一个群，按真实流程走一遍，边走边截图：
//   1. 你 @Neon 找 bug，Neon @Astra 修 → Astra 交 diff 卡 → 合并
//   2. Astra 和 Neon 讨论两轮，主持人 Sonnet 写结论 → 采纳进 SPEC
// 会消耗三家账号的额度。审批卡先截图再自动批准（只在这个临时项目里）。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nativeTheme, type BrowserWindow } from "electron";
import type { ApprovalPayload, ArtifactPayload, GroupSnapshot, MessagePayload, ProviderView } from "../shared/types.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SUM_JS = `// 把数组里的数加起来
function sum(xs) {
  let total = 0;
  for (let i = 1; i < xs.length; i++) total += xs[i];
  return total;
}

module.exports = { sum };
`;

export async function runLiveTest(win: BrowserWindow, outDir: string, projectDir: string): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const theme = process.env.AIWG_SELFTEST_THEME;
  if (theme === "light" || theme === "dark") nativeTheme.themeSource = theme;
  const t0 = Date.now();
  const sec = () => Math.round((Date.now() - t0) / 1000);
  const log: unknown[] = [];
  const note = (step: string, data: Record<string, unknown> = {}) => {
    log.push({ t: sec(), step, ...data });
    writeFileSync(join(outDir, "result.json"), JSON.stringify(log, null, 2));
  };
  let n = 0;
  const shot = async (name: string) => {
    const img = await win.webContents.capturePage();
    writeFileSync(join(outDir, `${String(++n).padStart(2, "0")}-${name}.png`), img.toPNG());
  };
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code, true) as Promise<T>;
  const call = <T>(method: string, ...args: unknown[]): Promise<T> =>
    js<T>(`window.aiwg.call(${[method, ...args].map((a) => JSON.stringify(a)).join(", ")})`);

  const approved = new Set<number>();
  /** 有待批的审批卡：滚到它、截图，然后批准 */
  const handleApprovals = async (s: GroupSnapshot) => {
    for (const e of s.events) {
      const p = e.payload as unknown as ApprovalPayload;
      if (e.kind !== "approval" || p.decision || approved.has(e.id)) continue;
      approved.add(e.id);
      await js(`document.querySelector('.card.approval.pending')?.scrollIntoView({block:'center', behavior:'instant'}); document.querySelector('.stream')?.dispatchEvent(new Event('scroll'))`);
      await sleep(600);
      await shot("approval");
      note("approval", { action: p.action, detail: p.detail.slice(0, 200), source: p.source });
      await call("decideApproval", e.id, "allow");
    }
  };
  const busy = (s: GroupSnapshot) => s.runtimes.some((r) => r.state === "running" || r.state === "starting" || r.state === "queued" || r.queued > 0);
  /** 等到所有成员都闲下来（或超时），期间每隔一会儿截一张 */
  const runUntilIdle = async (groupId: string, label: string, maxMs: number, every = 9000) => {
    const start = Date.now();
    let lastShot = 0;
    let sawBusy = false;
    let idleSince = 0;
    while (Date.now() - start < maxMs) {
      const s = await call<GroupSnapshot>("getSnapshot", groupId);
      await handleApprovals(s);
      const b = busy(s);
      sawBusy ||= b;
      if (Date.now() - lastShot > every && b) {
        lastShot = Date.now();
        await shot(`${label}-${sec()}s`);
      }
      if (!b && sawBusy) {
        idleSince ||= Date.now();
        // 成员之间互相 @ 时中间可能有一小段空档
        if (Date.now() - idleSince > 6000) return true;
      } else idleSince = 0;
      if (!sawBusy && Date.now() - start > 20000) return false;
      await sleep(1500);
    }
    note("timeout", { label });
    return false;
  };

  try {
    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "src", "sum.js"), SUM_JS);
    writeFileSync(join(projectDir, "README.md"), "# 小算术库\n\n`src/sum.js`：数组求和。\n");
    await sleep(2500);

    // 各家的模型列表是启动后异步拉的：等每家都拉完（最多 90 秒）
    let providers = await call<ProviderView[]>("listProviders");
    for (let i = 0; i < 90 && providers.some((p) => !p.loaded); i++) {
      await sleep(1000);
      providers = await call<ProviderView[]>("listProviders");
    }
    note("providers", { list: providers.map((p) => ({ id: p.id, loaded: p.loaded, models: p.models.length, error: p.discoveryError })) });
    const pick = (id: string, prefer: RegExp) => {
      const ms = providers.find((p) => p.id === id)?.models ?? [];
      return (ms.find((m) => prefer.test(m.id)) ?? ms[0])?.id;
    };
    const models = { claude: pick("claude", /sonnet-5-5/), codex: pick("codex", /./), agy: pick("agy", /flash|neon/) };
    note("models", models);
    if (!models.claude || !models.codex || !models.agy) throw new Error(`有一家没有模型：${JSON.stringify(models)}`);

    const group = await call<{ id: string }>("createGroup", {
      name: "小算术库",
      rootDir: projectDir,
      goal: "修好 src/sum.js 的求和 bug，并补上最小测试。",
      dispatchMode: "manual",
      hostIndex: 0,
      commitExisting: true,
      members: [
        { providerId: "claude", name: "Sonnet", model: models.claude, effort: "low", roleIds: ["host"], roleExtra: "发言简短。", permissionTier: "readonly" },
        { providerId: "codex", name: "Astra", model: models.codex, effort: "low", roleIds: ["implementer"], roleExtra: "发言简短。", permissionTier: "workspace", scopeGlobs: ["src/**", "test/**"] },
        { providerId: "agy", name: "Neon", model: models.agy, effort: "low", roleIds: ["reviewer"], roleExtra: "发言简短。", permissionTier: "readonly" },
      ],
    });
    note("createGroup", { id: group.id });
    await sleep(1500);
    await js(`[...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent?.trim() === '小算术库')?.click()`);
    await sleep(1500);
    let s = await call<GroupSnapshot>("getSnapshot", group.id);
    const main = s.topics[0]!.id;
    const names = new Map(s.members.map((m) => [m.id, m.name]));

    // 1. 找 bug → 互相 @ → 修 → diff 卡
    await call("sendMessage", group.id, main, "@Neon 看看 src/sum.js 有没有 bug。找到的话直接 @Astra 让它修，并补一个最小测试（node 自带的 assert 就行）。");
    await sleep(2000);
    await shot("sent");
    const ok1 = await runUntilIdle(group.id, "bugfix", 12 * 60_000);
    s = await call<GroupSnapshot>("getSnapshot", group.id);
    await js(`document.querySelector('.stream').scrollTop = 1e6`);
    await sleep(800);
    await shot("bugfix-done");
    const diff = s.events.find((e) => e.kind === "artifact" && (e.payload as unknown as ArtifactPayload).type === "diff");
    note("bugfix", { finished: ok1, diffCard: Boolean(diff), messages: s.events.filter((e) => e.kind === "message").map((e) => `${e.memberId ? names.get(e.memberId) : "你"}${(e.payload as unknown as MessagePayload).fallback ? "(代发)" : ""} h${e.hops}`) });
    if (diff) {
      await js(`[...document.querySelectorAll('.card.diff-card')].pop()?.scrollIntoView({block:'center', behavior:'instant'}); document.querySelector('.stream')?.dispatchEvent(new Event('scroll'))`);
      await sleep(800);
      await shot("diff-card");
      const after = await call<{ payload: ArtifactPayload }>("mergeArtifact", diff.id);
      note("merge", { merged: Boolean(after.payload.mergedAt), error: after.payload.mergeError ?? null, stat: after.payload.stat });
      await sleep(1200);
      await shot("merged");
    }

    // 2. 讨论两轮，主持人收尾
    const others = s.members.filter((m) => m.name !== "Sonnet").map((m) => m.id);
    const d = await call<{ id: string; topicId: string }>("startDiscussion", group.id, {
      parentTopicId: main,
      question: "sum.js 要不要改写成 TypeScript？每人一两句理由。",
      memberIds: others,
      maxRounds: 2,
      order: "round",
      earlyStop: true,
    });
    await sleep(1500);
    await js(`document.querySelector('button.tab.disc')?.click()`);
    await sleep(1500);
    await shot("discussion-start");
    const start = Date.now();
    let disc: { status: string; conclusion: string | null; round: number } | undefined;
    let lastShot = 0;
    while (Date.now() - start < 12 * 60_000) {
      s = await call<GroupSnapshot>("getSnapshot", group.id);
      await handleApprovals(s);
      disc = s.discussions.find((x) => x.id === d.id) as typeof disc;
      if (disc && (disc.status === "done" || disc.status === "stopped")) break;
      if (Date.now() - lastShot > 12000) {
        lastShot = Date.now();
        await shot(`discussion-${sec()}s`);
      }
      await sleep(2000);
    }
    await sleep(1500);
    await js(`document.querySelector('.stream').scrollTop = 1e6`);
    await sleep(600);
    await shot("discussion-done");
    note("discussion", { status: disc?.status, round: disc?.round, conclusion: disc?.conclusion?.slice(0, 400) ?? null });
    if (disc?.conclusion) {
      await js(`[...document.querySelectorAll('.tab')].find(e => e.textContent?.includes('主线'))?.click()`);
      await sleep(1200);
      await js(`document.querySelector('.stream').scrollTop = 1e6`);
      await sleep(600);
      await shot("conclusion-card");
      await call("adoptConclusion", d.id);
      await sleep(1500);
      await shot("adopted");
    }

    s = await call<GroupSnapshot>("getSnapshot", group.id);
    note("final", {
      runtimes: s.runtimes.map((r) => ({ name: names.get(r.memberId), state: r.state, turns: r.turns, in: r.usage.inputTokens ?? 0, out: r.usage.outputTokens ?? 0, error: r.lastError })),
      specHasDecision: s.spec.includes("TypeScript"),
      rendererErrors: await js<string[]>("window.__aiwgErrors ?? []"),
    });
  } catch (e) {
    note("error", { message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    await shot("error").catch(() => {});
  }
}

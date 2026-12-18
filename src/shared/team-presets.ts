import { tr } from "./i18n.js";
import type { MemberDraft } from "./types.js";

/** 团队预设：建群时一键拉进一整套成员（模型、强度、角色、补充要求、权限都配好），拉进来后照样能逐个改 */
export interface TeamPreset {
  id: string;
  name: string;
  description: string;
  members: MemberDraft[];
  /** 用这套预设建的群，上下文到多少 token 自动换新会话（别的群默认不设） */
  autoFreshTokens?: number;
}

type Seat = Omit<MemberDraft, "inheritPersonalSetup" | "scopeGlobs"> & { scopeGlobs?: string[] };
const seat = (s: Seat): MemberDraft => ({ inheritPersonalSetup: true, scopeGlobs: [], ...s });

// 角色定位和「什么时候说话」里已经写了的（只在被 @ 时说话、manifest 怎么写）不在补充要求里再说一遍：角色卡每次唤醒都带上
const BRIEF = "主线只回结论和 3 行摘要，细节写进文件，不转述聊天记录。";
/** 生信项目的会话容易滚得很长：这两套预设建的群默认 25 万 token 就换新会话 */
const PRESET_FRESH_TOKENS = 250_000;
const CONTEXT = "不全量读大表和长报告，只读表头、前几十行或汇总统计。";

const LEAD_FLOW =
  "一个项目的流转：需求和方案写进 SPEC.md → @Astra-审计 做跑前方案审查（影响核心结论的统计问题，开工前就 @Astra-算法 参与设计）→ @Opus-管线 先做输入体检再跑分析（同一问题卡 2 轮才转给 @Astra-算法）→ @Neon-视觉 定视觉规范，@Sonnet-作图 出样图，验收通过再批量（最多 3 轮，第 3 轮没过交给用户）→ @Neon-研究 补方法依据 → @Sonnet-交付 整理交付并跑质检 → 在单独的话题里 @Astra-审计 做终审（先只给需求、关键代码、结果摘要表，再给方案和交付稿；别告诉它别人的结论）→ 你汇总冻结。";

const GATE_FULL = "交付准入：产物同时满足「manifest 未失效 + 质检脚本通过 + 审计无未解决的重大问题」才能冻结交付；对客户的承诺和结论范围由你最后把关。";
// 轻量版没有审计和交付岗：准入只要求本编制做得到的事
const GATE_LITE = "交付前自己核对：产物在 manifest 里未失效、图已通过验收；对客户的承诺和结论范围由你最后把关。";

const lead = (flow: string, gate = GATE_FULL): MemberDraft =>
  seat({
    providerId: "claude",
    name: "Opus-总控",
    model: "claude-opus-5-5",
    effort: "medium",
    roleIds: ["host", "architect"],
    roleExtra: `保持轻量，上下文尽量压在 40k 以内：不读大文件；你只写 SPEC.md 和 outputs/manifest/index.md（产物汇总和失效标记：口径改了，就把受影响的下游产物标成失效）。干活放进子话题，主线只留结论。${flow}${gate}每个项目阶段结束写一条交接记录（含未决事项），方便开新会话接上。`,
    permissionTier: "workspace",
    scopeGlobs: ["SPEC.md", "outputs/manifest/index.md"],
  });

const pipeline = seat({
  providerId: "claude",
  name: "Opus-管线",
  model: "claude-opus-5-5",
  effort: "medium",
  roleIds: ["bio-pipeline", "tester"],
  roleExtra: `每做完一个分析模块写一条交接记录（含未决事项），不把上一个模块的报错带进下一个。`,
  permissionTier: "exec",
});

const figures = seat({
  providerId: "claude",
  name: "Sonnet-作图",
  model: "claude-sonnet-5-5",
  effort: "medium",
  roleIds: ["bio-viz"],
  roleExtra: `不碰管线脚本。每做完一个图组写一条交接记录。${BRIEF}`,
  permissionTier: "exec",
});

const visual = seat({
  providerId: "agy",
  name: "Neon-视觉",
  model: "gemini-4-neon",
  effort: "high",
  roleIds: ["bio-figure-qa"],
  roleExtra: `不通过就写清楚要改什么；同一张图最多打回 3 轮。`,
  permissionTier: "readonly",
});

export const TEAM_PRESETS: TeamPreset[] = [
  {
    id: "bio-studio",
    name: tr("生信工作室 · 标准版（8 人）", "Bioinformatics studio · standard (8 members)"),
    description: tr(
      "完整分析项目用：Opus 总控和管线，Sonnet 作图和交付，Astra 算法和独立审计（每单默认 3 次），Neon 视觉和研究。交接走 outputs/manifest/。",
      "For full analysis projects: Opus lead and pipeline, Sonnet figures and delivery, Astra for algorithms and independent audit (3 calls per job by default), Neon for visuals and research. Hand-offs go through outputs/manifest/.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      lead(
        `${LEAD_FLOW}Astra 额度最紧：每单默认 3 次（跑前审查 1、终审 1 且两阶段合算、攻关 1），再多先问用户。`,
      ),
      pipeline,
      figures,
      seat({
        providerId: "codex",
        name: "Astra-算法",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["implementer", "advisor"],
        roleExtra: `专攻复杂统计和核心算法（Cox、LASSO、Bootstrap、约束优化）：影响核心结论的统计问题在开工前参与设计；工程问题等 Opus-管线 连续 2 轮没解决再接手。干完就交，上下文守在 80k 以内。${CONTEXT}${BRIEF}`,
        permissionTier: "exec",
      }),
      seat({
        providerId: "codex",
        name: "Astra-审计",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["bio-stats-auditor", "devils-advocate"],
        roleExtra: `在单独的审计话题里工作。`,
        permissionTier: "readonly",
      }),
      visual,
      seat({
        providerId: "agy",
        name: "Neon-研究",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["researcher"],
        roleExtra: `查文献和方法学依据，给原始出处、证据和局限性，写进 docs/ 下的文档；不写交付说明。${BRIEF}`,
        permissionTier: "workspace",
      }),
      seat({
        providerId: "claude",
        name: "Sonnet-交付",
        model: "claude-sonnet-5-5",
        effort: "medium",
        roleIds: ["delivery-qa", "writer"],
        roleExtra: `不改分析结果和图，只整理、检查和写交付文档。${CONTEXT}`,
        permissionTier: "exec",
      }),
    ],
  },
  {
    id: "bio-studio-lite",
    name: tr("生信工作室 · 轻量版（4 人）", "Bioinformatics studio · lite (4 members)"),
    description: tr(
      "日常小单、补图、返修用：Opus 总控和管线，Sonnet 作图，Neon 视觉。需要审计或攻关时再临时拉人。",
      "For small jobs, extra figures and revisions: Opus lead and pipeline, Sonnet figures, Neon visuals. Add an auditor or specialist only when needed.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      lead(
        "一个小单的流转：需求写进 SPEC.md → @Opus-管线 先做输入体检再跑分析 → @Neon-视觉 定视觉规范，@Sonnet-作图 出样图，验收通过再批量（最多 3 轮，第 3 轮没过交给用户）→ 你汇总交付。只改图的活直接 @Sonnet-作图 和 @Neon-视觉。涉及建模或统计口径的活，先提醒用户拉一位独立审计。",
        GATE_LITE,
      ),
      pipeline,
      figures,
      visual,
    ],
  },
];

/** 把预设成员变成草稿：名字和已有成员重名时加序号 */
export function draftsFromPreset(preset: TeamPreset, taken: string[]): MemberDraft[] {
  const used = [...taken];
  return preset.members.map((m) => {
    let name = m.name;
    for (let i = 2; used.includes(name); i++) name = `${m.name}${i}`;
    used.push(name);
    return { ...m, name, roleIds: [...m.roleIds], scopeGlobs: [...(m.scopeGlobs ?? [])] };
  });
}

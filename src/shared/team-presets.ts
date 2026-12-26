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
  contextLimit: 150_000,
});

const visual = seat({
  providerId: "agy",
  name: "Neon-视觉",
  model: "gemini-4-neon",
  effort: "high",
  roleIds: ["bio-figure-qa"],
  roleExtra: `不通过就写清楚要改什么；同一张图最多打回 3 轮。`,
  permissionTier: "readonly",
  contextLimit: 120_000,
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
      seat({ ...figures, contextLimit: 150_000 }),
      seat({ ...visual, contextLimit: 120_000 }),
    ],
  },
  {
    id: "bio-studio-astra-host",
    name: tr("生信工作室 · Astra 主持版（8 人）", "Bioinformatics studio · Astra host (8 members)"),
    description: tr(
      "适合完整生信项目：Astra 只主持和对接用户，Opus 管线执行，Astra 算法攻关，Opus 独立审计，Neon 研究与视觉，Sonnet 作图和交付。",
      "For full bioinformatics projects: Astra coordinates and handles user communication, Opus runs the pipeline, Astra handles statistical methods, Opus independently audits, Neon covers research and visual review, and Sonnet handles figures and delivery.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      seat({
        providerId: "codex",
        name: "Astra-主持",
        model: "gpt-6.3-astra",
        effort: "medium",
        roleIds: ["host"],
        roleExtra: `你只负责拆任务、派工、收结论、和用户对接；不查资料、不读大表、不跑分析或服务器命令。用户点名成员时，本轮立即把任务派给该成员，不自行替代执行；调研派给 Neon-研究，数据和服务器派给 Opus-管线，统计设计或算法派给 Astra-算法，独立审计派给 Opus-审计，作图派给 Sonnet-作图，视觉验收派给 Neon-视觉，交付质检派给 Sonnet-交付。一个可验收产物一张任务卡，写清输入、产物、验收条件；无依赖的任务才并行。缺数据或证据就标阻塞并向用户说明，不用替代数据继续。你只维护 SPEC.md 和 manifest 索引；主线只回结论和 3 行摘要。`,
        permissionTier: "workspace",
        scopeGlobs: ["SPEC.md", "outputs/manifest/index.md"],
        contextLimit: 80_000,
      }),
      seat({
        providerId: "claude",
        name: "Opus-管线",
        model: "claude-opus-5-6",
        effort: "medium",
        roleIds: ["bio-pipeline", "tester"],
        roleExtra: `负责原始数据追溯、服务器环境、输入体检和分析运行。正式分析前把来源、绝对路径、文件大小与哈希、样本数和 ID 匹配结果写进 manifest；原件缺失或校验不符时先标阻塞。每个可验收模块单独留 manifest 和短交接，不把大表或整段日志贴进群。`,
        permissionTier: "exec",
        contextLimit: 180_000,
      }),
      seat({
        providerId: "codex",
        name: "Astra-算法",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["implementer", "advisor"],
        roleExtra: `负责复杂统计设计和核心算法（Cox、LASSO、Bootstrap、约束优化及统计口径争议）。影响核心结论时在开工前介入；普通服务器和数据处理由 Opus-管线负责，只有明确的统计/算法问题才接手。交付可复现脚本、参数和验收条件，不代替管线生成正式结果。`,
        permissionTier: "exec",
        contextLimit: 120_000,
      }),
      seat({
        providerId: "claude",
        name: "Opus-审计",
        model: "claude-opus-5-6",
        effort: "high",
        roleIds: ["bio-stats-auditor", "devils-advocate"],
        roleExtra: `保持独立，只在方案门和交付门介入；先独立审需求、关键代码和摘要结果，再对照已确认方案。只给带位置的发现和放行结论，不替执行人改结果。`,
        permissionTier: "readonly",
        contextLimit: 120_000,
      }),
      seat({
        providerId: "agy",
        name: "Neon-研究",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["researcher"],
        roleExtra: `负责方法学和关键文献核实，优先找原始出处，记录证据、适用条件和局限，写入 docs/；收到调研任务就直接开工并回报，不等待主持人自己先查。`,
        permissionTier: "workspace",
        contextLimit: 150_000,
      }),
      figures,
      visual,
      seat({
        providerId: "claude",
        name: "Sonnet-交付",
        model: "claude-sonnet-5-6",
        effort: "medium",
        roleIds: ["delivery-qa", "writer"],
        roleExtra: `只整理已验收的结果和交付文档，不改分析结果或图。质检先跑固定脚本，报告缺失/空文件、哈希、旧值和正文数字不一致；有失败项就列清单退回对应负责人。`,
        permissionTier: "exec",
        contextLimit: 150_000,
      }),
    ],
  },
  {
    id: "dev-team",
    name: tr("软件开发 · 精简版（4 人）", "Software engineering · lean (4 members)"),
    description: tr(
      "全栈 / Electron / 工具开发用：Opus 主持和架构，Sonnet 编码和测试，Astra 跨家族独立审计，Neon 仅在界面任务时做 UI 验收。",
      "For full-stack, Electron, and tooling projects: Opus leads and designs, Sonnet implements and tests, Astra does cross-family audit, and Neon reviews UI when needed.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      seat({
        providerId: "claude",
        name: "Opus-主持",
        model: "claude-opus-5-6",
        effort: "medium",
        roleIds: ["host", "architect"],
        roleExtra: `只拆任务、定接口、盯进度和收口，不改业务代码、不跑构建或调研。只维护 SPEC.md。流转：需求写进 SPEC.md → @Sonnet-开发 实现并跑测试 → 交付前或同一问题连卡 2 轮时 @Astra-审计 独立审查（只喂 SPEC、diff 和报错证据）→ 涉及界面时 @Neon-UI验收 看截图验收。审核和返修最多 2 轮，第 3 轮交给用户拍板。${BRIEF}`,
        permissionTier: "workspace",
        scopeGlobs: ["SPEC.md"],
        contextLimit: 80_000,
      }),
      seat({
        providerId: "claude",
        name: "Sonnet-开发",
        model: "claude-sonnet-5-6",
        effort: "medium",
        roleIds: ["implementer", "tester"],
        roleExtra: `负责编码、补测试、跑构建和按审查意见返修。完成必须附命令与测试结果；同一个问题改了 2 轮没解决就停下说明卡点，请主持人转交 @Astra-审计 定位根因。${BRIEF}`,
        permissionTier: "exec",
        contextLimit: 180_000,
      }),
      seat({
        providerId: "codex",
        name: "Astra-审计",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["reviewer", "devils-advocate"],
        roleExtra: `跨家族独立审计，只在交付前审查 diff 或同一问题连续 2 轮卡死时上场。只审不写，给出带文件与行号的真实缺陷（正确性、并发、边界、安全）和放行结论，原作者返修。${BRIEF}`,
        permissionTier: "readonly",
        contextLimit: 120_000,
      }),
      seat({
        providerId: "agy",
        name: "Neon-UI验收",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["ui-qa"],
        roleExtra: `只在界面或视觉任务时介入，直接看截图或 capture_page 成品，按严重程度列视觉与交互问题，不改代码；同一页面最多打回 2 轮。${BRIEF}`,
        permissionTier: "readonly",
        contextLimit: 120_000,
      }),
    ],
  },
  {
    id: "bio-delivery-lean",
    name: tr("生信交付 · 精简版（5 人）", "Bioinformatics delivery · lean (5 members)"),
    description: tr(
      "生信与科研接活精简编制：Opus 总控定口径，Sonnet 分两席分别跑管线与作图交付，Neon 负责视觉与文献溯源，Astra 独立统计审计。交接走 outputs/manifest/。",
      "Lean bioinformatics delivery team: Opus leads and sets specs, two Sonnet seats separate pipeline from figures/delivery, Neon handles visual QA and literature, and Astra does independent statistical audit.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      seat({
        providerId: "claude",
        name: "Opus-总控",
        model: "claude-opus-5-6",
        effort: "high",
        roleIds: ["host", "architect"],
        roleExtra: `只维护 SPEC.md 和 outputs/manifest/index.md，不读大表、不跑分析命令。流转：需求和口径写进 SPEC.md → @Astra-统计审计 做跑前方案审查 → @Sonnet-管线 做输入体检并跑分析 → @Neon-视觉研究 定视觉规范并补方法依据，@Sonnet-作图交付 出样图验收后批量出图并跑质检脚本 → 单独话题里 @Astra-统计审计 做独立盲审 → 你汇总冻结交付。${GATE_FULL}${BRIEF}`,
        permissionTier: "workspace",
        scopeGlobs: ["SPEC.md", "outputs/manifest/index.md"],
        contextLimit: 80_000,
      }),
      seat({
        providerId: "claude",
        name: "Sonnet-管线",
        model: "claude-sonnet-5-6",
        effort: "medium",
        roleIds: ["bio-pipeline", "tester"],
        roleExtra: `只负责输入体检、R/Python 分析管线和分模块 manifest 记录，不碰交付稿。同一问题卡 2 轮就停下说明卡点，请主持人转交 @Astra-统计审计 诊断。${CONTEXT}${BRIEF}`,
        permissionTier: "exec",
        contextLimit: 180_000,
      }),
      seat({
        providerId: "claude",
        name: "Sonnet-作图交付",
        model: "claude-sonnet-5-6",
        effort: "medium",
        roleIds: ["bio-viz", "delivery-qa", "writer"],
        roleExtra: `独立会话：只读 outputs/manifest/ 里未失效的结果表出图，不改管线脚本与分析结果；先出样图经 @Neon-视觉研究 验收再批量，最后跑固定质检脚本并整理交付文档。${CONTEXT}${BRIEF}`,
        permissionTier: "exec",
        contextLimit: 150_000,
      }),
      seat({
        providerId: "agy",
        name: "Neon-视觉研究",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["bio-figure-qa", "researcher"],
        roleExtra: `定视觉规范并直接看 PNG/PDF 成品图验收（同一张图最多打回 3 轮）；同时按需核实方法学与原始文献出处，记录写入 docs/，不改分析结果和交付稿。${BRIEF}`,
        permissionTier: "workspace",
        scopeGlobs: ["docs/**"],
        contextLimit: 150_000,
      }),
      seat({
        providerId: "codex",
        name: "Astra-统计审计",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["bio-stats-auditor", "devils-advocate"],
        roleExtra: `跨家族独立审计，只在跑前方案门、交付前终审或管线连卡 2 轮时介入。在单独审计话题里工作，只审不写，给出带位置的证据和放行结论。${CONTEXT}${BRIEF}`,
        permissionTier: "readonly",
        contextLimit: 120_000,
      }),
    ],
  },
  {
    id: "courseware-delivery",
    name: tr("课件交付 · 精简版（3 人）", "Courseware delivery · lean (3 members)"),
    description: tr(
      "课件与教学文档接活：Opus 教研主持盯规则，Sonnet 制作与返修，Neon 逐页看版面与合规性；遇复杂数理/规则争议时再临时拉 Astra 核题。",
      "For courseware and teaching material delivery: Opus oversees rules and structure, Sonnet authors and revises, and Neon checks every page for layout and compliance.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      seat({
        providerId: "claude",
        name: "Opus-教研主持",
        model: "claude-opus-5-6",
        effort: "medium",
        roleIds: ["host", "architect"],
        roleExtra: `只维护 SPEC.md，不直接改课件正文。流转：把做课规则、目标和验收清单写进 SPEC.md → @Sonnet-制作 按模块生成或修改课件与讲义 → @Neon-逐页验收 逐页核查版面、图文对应和规则合规性 → 最多返修 2 轮，第 3 轮交给用户定夺。遇复杂数理题干或规则争议时提醒用户临时拉 Astra 抽验。${BRIEF}`,
        permissionTier: "workspace",
        scopeGlobs: ["SPEC.md"],
        contextLimit: 80_000,
      }),
      seat({
        providerId: "claude",
        name: "Sonnet-制作",
        model: "claude-sonnet-5-6",
        effort: "medium",
        roleIds: ["implementer", "writer"],
        roleExtra: `按 SPEC.md 里的做课规则生产课件、讲义、脚本与导出产物，按验收清单逐条返修并汇报修改位置。${BRIEF}`,
        permissionTier: "exec",
        contextLimit: 160_000,
      }),
      seat({
        providerId: "agy",
        name: "Neon-逐页验收",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["ui-qa", "reviewer"],
        roleExtra: `逐页检查导出页面或文档截图的排版、字号、图文对应、错别字与做课规则合规性；按页码和严重程度列清单，不改文件，最多打回 2 轮。${BRIEF}`,
        permissionTier: "readonly",
        contextLimit: 120_000,
      }),
    ],
  },
  {
    id: "paper-repro",
    name: tr("论文复现与调研（4 人）", "Paper reproduction & research (4 members)"),
    description: tr(
      "论文复现、方法学溯源与速通学习：Opus 主持综合，Neon 吃长文献并联网溯源，Sonnet 配环境复现实验，Astra 独立核对公式与复现偏差。",
      "For paper reproduction and deep research: Opus coordinates, Neon reads long papers and traces sources, Sonnet implements and runs experiments, and Astra audits formulas and discrepancies.",
    ),
    autoFreshTokens: PRESET_FRESH_TOKENS,
    members: [
      seat({
        providerId: "claude",
        name: "Opus-主持综合",
        model: "claude-opus-5-6",
        effort: "medium",
        roleIds: ["host", "architect"],
        roleExtra: `只维护 SPEC.md，不亲自查文献或跑实验。流转：目标与复现范围写进 SPEC.md → @Neon-文献溯源 梳理原始论文、公式、参数与官方实现写入 docs/ → @Sonnet-复现实现 配环境跑实验并输出数值对照表 → @Astra-方法审计 核对公式推导、实验设置与原论文差异及偏差根因 → 你汇总结论。审核返修最多 2 轮。${BRIEF}`,
        permissionTier: "workspace",
        scopeGlobs: ["SPEC.md"],
        contextLimit: 80_000,
      }),
      seat({
        providerId: "agy",
        name: "Neon-文献溯源",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["researcher"],
        roleExtra: `通读长 PDF 与相关文献、联网核对原始出处和官方仓库，整理方法要点、关键超参、局限性与速通笔记写入 docs/；所有引用和数字须标明原文页码或章节位置。${BRIEF}`,
        permissionTier: "workspace",
        scopeGlobs: ["docs/**"],
        contextLimit: 180_000,
      }),
      seat({
        providerId: "claude",
        name: "Sonnet-复现实现",
        model: "claude-sonnet-5-6",
        effort: "medium",
        roleIds: ["implementer", "tester"],
        roleExtra: `负责环境配置、复现代码编写、运行实验与生成数值对照结果；同一复现偏差连卡 2 轮就停下整理日志和对照表，请主持人转交 @Astra-方法审计 排查。${BRIEF}`,
        permissionTier: "exec",
        contextLimit: 180_000,
      }),
      seat({
        providerId: "codex",
        name: "Astra-方法审计",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["reviewer", "devils-advocate"],
        roleExtra: `只审不写：独立核对数学推导、实验设置、数据处理与原论文是否一致，定位复现结果偏差的真实根因，给出带文件/行号与公式位置的结论。${BRIEF}`,
        permissionTier: "readonly",
        contextLimit: 120_000,
      }),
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

import { tr } from "./i18n.js";
import type { MemberDraft } from "./types.js";

/** 团队预设：建群时一键拉进一整套成员（模型、强度、角色、补充要求、权限都配好），拉进来后照样能逐个改 */
export interface TeamPreset {
  id: string;
  name: string;
  description: string;
  members: MemberDraft[];
}

const ONLY_AT = "除了被 @ 或派到任务，不在主线插嘴。";

export const TEAM_PRESETS: TeamPreset[] = [
  {
    id: "bio-studio",
    name: tr("生信工作室（8 人）", "Bioinformatics studio (8 members)"),
    description: tr(
      "按上下文生命周期拆岗：Opus 总控只派活，Claude 管线、作图各自干重活，Astra 攻统计难题和盲审，Neon 审图、调研写文档，Sonnet 做交付自核。交接走 outputs/manifest.md。",
      "Roles split by context lifetime: an Opus lead only dispatches, Claude members run the pipeline and draw figures, Astra handles hard stats and blind review, Neon checks figures and writes docs, Sonnet does delivery checks. Hand-offs go through outputs/manifest.md.",
    ),
    members: [
      {
        providerId: "claude",
        name: "Opus-总控",
        model: "claude-opus-5-5",
        effort: "medium",
        roleIds: ["host", "architect"],
        roleExtra:
          "保持轻量：只拆任务、派活、维护 SPEC.md、收尾汇总，不读大文件、不写代码，主线上下文压在 40k 以内。干活放进子话题，主线只留结论（产物路径 + 关键结果 + 3 行摘要）。交接走 outputs/manifest.md：让下一位去读 manifest，不转述聊天记录。一个分析模块的流转：跑前方案 @Astra-盲审 挑漏洞定稿 → @Claude-管线 跑分析写 manifest（同一问题卡 2 轮就转给 @Astra-尖刀）→ @Claude-作图 读表出图 → @Neon-审图 验图直到通过 → @Sonnet-质检 做哈希、禁用词、数值一致性自核，@Neon-调研文档 写口径说明和问答稿 → 你汇总冻结交付。",
        permissionTier: "readonly",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "claude",
        name: "Claude-管线",
        model: "claude-opus-5-5",
        effort: "medium",
        roleIds: ["bio-pipeline", "tester"],
        roleExtra: `每跑完一个分析模块就收尾，不把上一个模块的报错带进下一个。${ONLY_AT}`,
        permissionTier: "exec",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "claude",
        name: "Claude-作图",
        model: "claude-opus-5-5",
        effort: "medium",
        roleIds: ["bio-viz"],
        roleExtra: `只读干净的结果表，不碰管线脚本。${ONLY_AT}`,
        permissionTier: "exec",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "codex",
        name: "Astra-尖刀",
        model: "gpt-6.3-astra",
        effort: "medium",
        roleIds: ["implementer", "advisor"],
        roleExtra: `专啃数学、统计敏感的核心建模脚本（Cox、LASSO、Bootstrap、约束优化），也接手 Claude-管线 改 2 轮还没解决的问题。干完就交，上下文守在 80k 以内。${ONLY_AT}`,
        permissionTier: "exec",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "codex",
        name: "Astra-盲审",
        model: "gpt-6.3-astra",
        effort: "high",
        roleIds: ["bio-stats-auditor", "devils-advocate"],
        roleExtra: `写审分离：你只审不写。${ONLY_AT}`,
        permissionTier: "readonly",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "agy",
        name: "Neon-审图",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["bio-figure-qa"],
        roleExtra: `看 Claude-作图 导出的成品图，不通过就写清楚要改什么。${ONLY_AT}`,
        permissionTier: "readonly",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "claude",
        name: "Sonnet-质检",
        model: "claude-sonnet-5-5",
        effort: "medium",
        roleIds: ["delivery-qa"],
        roleExtra: `只跑校验，不改文件。${ONLY_AT}`,
        permissionTier: "readonly",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
      {
        providerId: "agy",
        name: "Neon-调研文档",
        model: "gemini-4-neon",
        effort: "high",
        roleIds: ["researcher", "writer"],
        roleExtra: `查方法学先例和文献依据（给出处），整理交付说明，起草客户风险问答稿。只写文档文件。${ONLY_AT}`,
        permissionTier: "workspace",
        inheritPersonalSetup: true,
        scopeGlobs: [],
      },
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

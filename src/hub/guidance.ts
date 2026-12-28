import pkg from "../../package.json" with { type: "json" };
import type { Store } from "./store.js";
import type { FeatureUsage, Group, Member, Task } from "../shared/types.js";

// Minor releases retain training. Bump the curriculum only for incompatible workflow changes.
const curriculum = pkg.version.split(".")[0] + "/1";
type Role = "host" | "review" | "owner";
const intro: Record<Role, string> = {
  host: "主持先查待办，必要时 create_task 明确负责人和验收，勿重复派工。",
  review: "独立核验证据，指定验收人用 update_task(done/blocked) 写理由。",
  owner: "接单先核对验收条件，有验收人时 update_task(review) 附证据。",
};
const day = 86400000;
export function planGuide(
  store: Store,
  group: Group,
  member: Member,
  input: {
    review?: boolean;
    assigned?: boolean;
    task?: Task;
    topicId?: string;
    text: string;
    enabled: boolean;
  },
  now = Date.now(),
) {
  if (!input.enabled) return;
  const { task } = input;
  const owner = task
    ? task.ownerId === member.id &&
      !task.cancelled &&
      !task.proposed &&
      !task.waitingForDeps &&
      task.status !== "review" &&
      task.status !== "done"
    : false;
  const review =
    input.review ||
    (task?.reviewerId === member.id && task.status === "review");
  const role: Role = review
    ? "review"
    : owner || input.assigned
      ? "owner"
      : group.hostMemberId === member.id
        ? "host"
        : member.roleIds.includes("reviewer")
          ? "review"
          : "owner";
  const key = "training:" + member.id;
  const state = store.getSetting<{
    version: string;
    roles: Role[];
    recent: Record<string, number>;
  }>(key);
  const current =
    state?.version === curriculum
      ? state
      : {
          version: curriculum,
          roles: [],
          recent: {} as Record<string, number>,
        };
  const lines: string[] = [];
  if (!current.roles.includes(role)) {
    if (!current.roles.length)
      lines.push("缺上下文用 read_history(query)，不熟流程查 member_guide()。");
    lines.push(intro[role]);
    current.roles.push(role);
  }
  // Remove negated cues only from the classifier. Keep the user's original words in the prompt.
  const text = input.text
    .replace(
      /(?:不再|没有|不用|无需|不要|不必|不|别|勿|未|取消|暂停|避免|禁止)\s*(?:再|立即|现在|直接|提前|继续)?\s*(?:卡住|阻塞|受阻|缺权限|需要批准|批准|交付|结项|提交验收|交成果)/gu,
      "",
    )
    .replace(
      /\b(?:not|never|don't|no longer)\s+(?:blocked|deliver|ship|sign.off)\b/gi,
      "",
    )
    .replace(/(?:阻塞|受阻|卡住)(?:问题)?已(?:解决|解除|恢复)/gu, "");
  const blocked =
    (task?.status === "blocked" &&
      !/已解决|已解除|不再阻塞|恢复正常|\bunblocked\b/i.test(input.text)) ||
    /卡住|阻塞|受阻|缺权限|没(?:有)?权限|需要批准|\bblocked\b|permission denied/i.test(
      text,
    );
  const delivery =
    /交付|结项|提交验收|交成果|\b(deliver|ship|sign.off)\b/i.test(text);
  const long =
    /长任务|阶段|分批|续做|断点|接力|分片|long.running|checkpoint|resume work/i.test(
      input.assigned && task ? text + "\n" + task.title : text,
    );
  const rework =
    owner &&
    input.assigned &&
    task?.status === "blocked" &&
    task.reviewerId &&
    task.feedback &&
    (task.reviewRounds ?? 0) > 0 &&
    (task.reviewRounds ?? 0) <= 2;
  const scene = review
    ? "review"
    : rework
      ? "rework"
      : blocked
        ? "blocked"
        : delivery
          ? "delivery"
          : long
            ? "phase"
            : "";
  if (scene) {
    const id =
      role + ":" + scene + ":" + (task?.id ?? input.topicId ?? "general");
    if (current.recent[id] === undefined || current.recent[id]! <= now - day) {
      if (scene === "rework")
        lines.push("返工先核对上次反馈，修正后复测并附证据重新提审。");
      if (scene === "blocked")
        lines.push(
          "卡住说明缺口，需协作 post_message @相关人，高风险操作先 request_approval 等批准。",
        );
      if (scene === "review" && !lines.includes(intro.review))
        lines.push(intro.review);
      if (
        scene === "delivery" &&
        role === "review" &&
        !lines.includes(intro.review)
      )
        lines.push(intro.review);
      if (scene === "delivery" && role !== "review")
        lines.push(
          owner
            ? "逐项验收，文件用 share_artifact 交付，任务附证据提审或完成。"
            : "逐项验收，文件用 share_artifact 交付。",
        );
      if (scene === "phase" && !owner)
        lines.push("缺阶段记录时用 read_history 核对原文和后续更正。");
      if (scene === "phase" && owner && !review)
        lines.push(
          "缺历史查 read_history；长任务阶段收尾能独立续做时，最后用 update_task(doing,checkpoint=true)，note 写结果、约束和下一步。",
        );
      current.recent[id] = now;
      current.recent = Object.fromEntries(
        Object.entries(current.recent)
          .filter(([, at]) => at > now - day)
          .slice(-32),
      );
    }
  }
  if (!lines.length) return;
  return {
    text: "[群匠] " + lines.join(""),
    delivered: () => store.setSetting(key, current),
  };
}

export function startUsage(store: Store, groupId: string) {
  const key = "features:" + groupId;
  const state = store.getSetting<FeatureUsage>(key);
  if (state) return state;
  const initial: FeatureUsage = { since: Date.now(), tools: {} };
  store.setSetting(key, initial);
  return initial;
}
export function recordUse(
  store: Store,
  groupId: string,
  name: string,
  ok: boolean,
) {
  const usage = startUsage(store, groupId);
  const row = (usage.tools[name] ??= { calls: 0, errors: 0, last: 0 });
  row.calls++;
  if (!ok) row.errors++;
  row.last = Date.now();
  store.setSetting("features:" + groupId, usage);
  return usage;
}

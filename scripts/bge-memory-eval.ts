// Synthetic only. Start a local Ollama instance with bge-m3, set AIWG_BGE_PORT.
import { bundledBge } from "../src/hub/bge-worker.js";
import { Store } from "../src/hub/store.js";
import { localEmbedder, searchTaskMemory } from "../src/hub/memory-search.js";
import type { Task } from "../src/shared/types.js";

const db = new Store(":memory:");
const task: Task = {
  id: "job",
  code: "T-1",
  groupId: "g",
  topicId: "t",
  ownerId: "a",
  title: "Fixture",
  acceptance: "",
  status: "doing",
  scopeGlobs: [],
  assignedBy: null,
  proposed: false,
  createdAt: 1,
  updatedAt: 1,
};
let localTokens = 0;
const runtime = process.argv[2] ? bundledBge(process.argv[2]) : undefined;
if (process.argv[2] && !runtime) throw Error("Missing bundled runtime");
const embed = localEmbedder(undefined, db, (n) => (localTokens += n), runtime?.infer);
if (!embed) throw Error("Set AIWG_BGE_PORT to the local Ollama port");
const cases = [
  ["登录凭据泄露后，注销全部会话并轮换密钥。", "账号被盗怎么办"],
  ["磁盘可用空间低于阈值，删除过期临时文件。", "硬盘装满了怎么处理"],
  ["订单款项将在七个工作日内原路退回。", "退款多久到账"],
  ["交付前必须由第二位工程师独立复核。", "谁来把关代码质量"],
  ["备份数据库到只读快照，优先恢复最近一次完整副本。", "数据丢失后如何还原"],
  ["图片资源转换为 WebP 格式并减小尺寸。", "如何压缩照片"],
] as const;
const ids = cases.map(
  ([note]) =>
    db.appendEvent({
      groupId: "g",
      topicId: "t",
      memberId: "a",
      rootId: null,
      hops: 0,
      kind: "task_update",
      payload: { taskId: "T-1", status: "doing", note },
    }).id,
);
const noise = Number(process.argv[3] ?? 16);
for (let i = 0; i < noise; i++)
  db.appendEvent({
    groupId: "g",
    topicId: "t",
    memberId: "a",
    rootId: null,
    hops: 0,
    kind: "task_update",
    payload: { taskId: "T-1", status: "doing", note: "阶段 " + i + " 编译完成，等待下一批。" },
  });
let exact = 0,
  top1 = 0,
  top4 = 0;
for (const [i, [, query]] of cases.entries()) {
  const start = Date.now();
  const result = await searchTaskMemory(db, task, "a", query, 4, embed);
  if (!result.semantic) throw Error("No embedding result for fixture " + i);
  const rank = result.facts.findIndex((f) => f.id === ids[i]) + 1;
  if (cases.some(([text]) => text.includes(query))) exact++;
  if (rank === 1) top1++;
  if (rank > 0) top4++;
  console.log({ i, rank, ms: Date.now() - start });
}
console.log({ exact, top1, top4, count: cases.length, localTokens });
runtime?.close();
db.close();

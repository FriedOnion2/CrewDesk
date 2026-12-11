import { test } from "node:test";
import assert from "node:assert/strict";
import { decideWakes, inScope, mentionTargets, parseMentions, scopesOverlap } from "../src/hub/router.js";
import type { Member, Topic } from "../src/shared/types.js";

function m(id: string, name: string, providerId: string, over: Partial<Member> = {}): Member {
  return {
    id,
    groupId: "g",
    providerId,
    name,
    model: "x",
    effort: "low",
    roleIds: [],
    roleExtra: "",
    permissionTier: "readonly",
    inheritPersonalSetup: false,
    scopeGlobs: [],
    removed: false,
    createdAt: 0,
    ...over,
  };
}

const members = [m("1", "Astra", "codex"), m("2", "Sol", "codex"), m("3", "Neon", "agy"), m("4", "Solar", "claude"), m("5", "小明", "claude")];
const labels = new Map([
  ["codex", "Codex"],
  ["agy", "Antigravity"],
  ["claude", "Claude Code"],
]);
const targets = mentionTargets(members, labels);
const names = (text: string, explicit: string[] = []) => parseMentions(text, targets, explicit).map((t) => t.name).sort();

test("@ 解析：长名字优先、要有边界、中文名后跟标点、大小写不敏感", () => {
  assert.deepEqual(names("@Solar 和 @sol，看一下"), ["Sol", "Solar"]);
  assert.deepEqual(names("@Solx 不是任何人"), []);
  assert.deepEqual(names("@小明：你来"), ["小明"]);
  assert.deepEqual(names("邮箱 a@Astra.com 不算"), []);
  assert.deepEqual(names("没有 @", ["@Neon", "nobody"]), ["Neon"]);
});

test("@ 接入方式名叫醒这一家的全部成员；@所有人 叫醒全员", () => {
  const codex = parseMentions("@Codex 你们俩", targets)[0]!;
  assert.deepEqual(codex.memberIds.sort(), ["1", "2"]);
  assert.equal(parseMentions("@所有人 开会", targets)[0]!.memberIds.length, 5);
});

const topic: Topic = { id: "t", groupId: "g", name: "主线", memberIds: null, createdAt: 0 };

test("唤醒：只叫话题里的成员，不叫自己，第三跳不叫", () => {
  const ui: Topic = { ...topic, memberIds: ["1", "3"] };
  const mentioned = parseMentions("@Astra @Sol @Neon", targets);
  assert.deepEqual(decideWakes({ authorId: null, hops: 0, hopLimit: 2, mentioned, topic: ui, members, hostMemberId: null }).wake.sort(), ["1", "3"]);
  assert.deepEqual(decideWakes({ authorId: "1", hops: 1, hopLimit: 2, mentioned, topic, members, hostMemberId: null }).wake.sort(), ["2", "3"]);
  const third = decideWakes({ authorId: "3", hops: 2, hopLimit: 2, mentioned, topic, members, hostMemberId: null });
  assert.deepEqual(third.wake, []);
  assert.deepEqual(third.suppressed.sort(), ["1", "2"]);
});

test("唤醒：人类没 @ 人时叫主持人，离群的成员不叫", () => {
  assert.deepEqual(decideWakes({ authorId: null, hops: 0, hopLimit: 2, mentioned: [], topic, members, hostMemberId: "5" }).wake, ["5"]);
  const gone = members.map((x) => (x.id === "5" ? { ...x, removed: true } : x));
  assert.deepEqual(decideWakes({ authorId: null, hops: 0, hopLimit: 2, mentioned: [], topic, members: gone, hostMemberId: "5" }).wake, []);
});

test("负责范围：glob 匹配与重叠粗判", () => {
  assert.equal(inScope("src/login/form.tsx", ["src/login/**"]), true);
  assert.equal(inScope("src\\login\\form.tsx", ["src/login/"]), true);
  assert.equal(inScope("src/sync/a.ts", ["src/login/**", "*.md"]), false);
  assert.equal(inScope("README.md", ["*.md"]), true);
  assert.equal(inScope("docs/a.md", ["*.md"]), false);
  assert.equal(scopesOverlap(["src/login/**"], ["src/sync/**"]), false);
  assert.equal(scopesOverlap(["src/**"], ["src/sync/**"]), true);
  assert.equal(scopesOverlap([], ["src/sync/**"]), true);
});

test("唤醒：只有一个成员的话题（私聊）不 @ 也叫它；成员发言不受影响", () => {
  const solo = { ...topic, memberIds: ["2"] };
  assert.deepEqual(decideWakes({ authorId: null, hops: 0, hopLimit: 2, mentioned: [], topic: solo, members, hostMemberId: "5" }).wake, ["2"]);
  assert.deepEqual(decideWakes({ authorId: "2", hops: 0, hopLimit: 2, mentioned: [], topic: solo, members, hostMemberId: "5" }).wake, []);
});

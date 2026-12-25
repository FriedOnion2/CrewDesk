// 团队预设：成员引用的角色都存在、恰好一位主持人、名字不撞、拼出来的角色卡带上专岗说明
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_ROLES, composeRoleCard } from "../src/shared/roles.js";
import { TEAM_PRESETS, draftsFromPreset } from "../src/shared/team-presets.js";

test("团队预设的成员都能直接建群", () => {
  assert.deepEqual(TEAM_PRESETS.map((p) => p.id), [
    "bio-studio",
    "bio-studio-lite",
    "bio-studio-astra-host",
    "dev-team",
    "bio-delivery-lean",
    "courseware-delivery",
    "paper-repro",
  ]);
  for (const preset of TEAM_PRESETS) {
    const names = preset.members.map((m) => m.name);
    assert.equal(new Set(names).size, names.length, `${preset.id} 成员重名`);
    assert.equal(preset.members.filter((m) => m.roleIds.includes("host")).length, 1, `${preset.id} 要恰好一位主持人`);
    for (const m of preset.members) {
      for (const id of m.roleIds) assert.ok(BUILTIN_ROLES.some((r) => r.id === id), `${m.name} 的角色 ${id} 不存在`);
      assert.ok(m.model && m.providerId, `${m.name} 缺模型或接入`);
      // 主持人流程里 @ 到的名字都得是本预设里的成员
      for (const at of m.roleExtra.match(/@[\w\u4e00-\u9fa5-]+/g) ?? []) assert.ok(names.includes(at.slice(1)), `${preset.id} ${m.name} 提到了不存在的 ${at}`);
    }
  }
});

test("Astra 主持版：保留完整八席，点名即派工，关键岗位和权限分开", () => {
  const preset = TEAM_PRESETS.find((p) => p.id === "bio-studio-astra-host")!;
  assert.equal(preset.members.length, 8);
  const by = (name: string) => preset.members.find((m) => m.name === name)!;
  assert.equal(by("Astra-主持").providerId, "codex");
  assert.equal(by("Astra-主持").model, "gpt-6.3-astra");
  assert.deepEqual(by("Astra-主持").scopeGlobs, ["SPEC.md", "outputs/manifest/index.md"]);
  assert.equal(by("Astra-主持").contextLimit, 80_000);
  assert.match(by("Astra-主持").roleExtra, /用户点名成员时，本轮立即把任务派给该成员/);
  assert.match(by("Astra-主持").roleExtra, /不查资料、不读大表、不跑分析或服务器命令/);
  assert.equal(by("Opus-审计").permissionTier, "readonly");
  assert.equal(by("Opus-管线").roleIds.includes("bio-pipeline"), true);
  assert.equal(by("Astra-算法").model, "gpt-6.3-astra");
  assert.ok(preset.members.every((m) => m.contextLimit), "每个席位都带上下文上限");
  assert.equal(preset.autoFreshTokens, 250_000);
});

test("标准版：8 人，总控只能写 SPEC 和 manifest 索引，审计只读，交付能跑质检", () => {
  const bio = TEAM_PRESETS.find((p) => p.id === "bio-studio")!;
  assert.equal(bio.members.length, 8);
  const by = (n: string) => bio.members.find((m) => m.name === n)!;
  assert.equal(by("Opus-总控").permissionTier, "workspace");
  assert.deepEqual(by("Opus-总控").scopeGlobs, ["SPEC.md", "outputs/manifest/index.md"]);
  assert.equal(by("Astra-审计").permissionTier, "readonly");
  assert.equal(by("Sonnet-交付").permissionTier, "exec");
  assert.equal(by("Sonnet-作图").model, "claude-sonnet-5-5");
  const roles = by("Astra-审计").roleIds.map((id) => BUILTIN_ROLES.find((r) => r.id === id)!);
  const card = composeRoleCard(roles, by("Astra-审计").roleExtra, "Astra-审计");
  assert.match(card, /独立审计/);
  assert.match(card, /数据泄漏/);
  assert.match(card, /不得交付/);
});

test("轻量版：4 人，总控、管线、作图、视觉", () => {
  const lite = TEAM_PRESETS.find((p) => p.id === "bio-studio-lite")!;
  assert.deepEqual(lite.members.map((m) => m.name), ["Opus-总控", "Opus-管线", "Sonnet-作图", "Neon-视觉"]);
});

test("套用预设：和已有成员重名时加序号，不改预设本身", () => {
  const bio = TEAM_PRESETS.find((p) => p.id === "bio-studio")!;
  const drafts = draftsFromPreset(bio, ["Opus-总控", "Sonnet-交付"]);
  assert.equal(drafts[0]!.name, "Opus-总控2");
  assert.ok(drafts.some((d) => d.name === "Sonnet-交付2"));
  drafts[0]!.roleIds.push("x");
  drafts[0]!.scopeGlobs!.push("y");
  assert.deepEqual(bio.members[0]!.roleIds, ["host", "architect"]);
  assert.deepEqual(bio.members[0]!.scopeGlobs, ["SPEC.md", "outputs/manifest/index.md"]);
});

test("轻量版的总控不要求本编制没有的质检和审计", () => {
  const lite = TEAM_PRESETS.find((p) => p.id === "bio-studio-lite")!;
  const std = TEAM_PRESETS.find((p) => p.id === "bio-studio")!;
  assert.doesNotMatch(lite.members[0]!.roleExtra, /质检脚本通过/);
  assert.match(std.members[0]!.roleExtra, /质检脚本通过/);
});

test("生信预设建的群带 25 万 token 换会话上限，角色卡不重复纪律段", () => {
  for (const p of TEAM_PRESETS) {
    assert.equal(p.autoFreshTokens, 250_000);
    for (const m of p.members) assert.doesNotMatch(m.roleExtra, /只在被 @ 或派到任务时说话/, `${m.name} 的补充要求重复了说话规则`);
  }
});

test("新增四套精简预设：主持人锁写范围、审计跨家族且只读", () => {
  const byPreset = (id: string) => TEAM_PRESETS.find((p) => p.id === id)!;

  const dev = byPreset("dev-team");
  assert.deepEqual(dev.members.map((m) => m.name), ["Opus-主持", "Sonnet-开发", "Astra-审计", "Neon-UI验收"]);
  assert.deepEqual(dev.members[0]!.scopeGlobs, ["SPEC.md"]);
  assert.equal(dev.members.find((m) => m.name === "Astra-审计")!.permissionTier, "readonly");

  const bioLean = byPreset("bio-delivery-lean");
  assert.equal(bioLean.members.length, 5);
  assert.deepEqual(bioLean.members[0]!.scopeGlobs, ["SPEC.md", "outputs/manifest/index.md"]);
  assert.equal(bioLean.members.find((m) => m.name === "Astra-统计审计")!.permissionTier, "readonly");

  const courseware = byPreset("courseware-delivery");
  assert.deepEqual(courseware.members.map((m) => m.name), ["Opus-教研主持", "Sonnet-制作", "Neon-逐页验收"]);
  assert.deepEqual(courseware.members[0]!.scopeGlobs, ["SPEC.md"]);

  const paper = byPreset("paper-repro");
  assert.deepEqual(paper.members.map((m) => m.name), ["Opus-主持综合", "Neon-文献溯源", "Sonnet-复现实现", "Astra-方法审计"]);
  assert.deepEqual(paper.members.find((m) => m.name === "Neon-文献溯源")!.scopeGlobs, ["docs/**"]);
  assert.equal(paper.members.find((m) => m.name === "Astra-方法审计")!.permissionTier, "readonly");
});

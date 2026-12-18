// 团队预设：成员引用的角色都存在、恰好一位主持人、名字不撞、拼出来的角色卡带上专岗说明
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_ROLES, composeRoleCard } from "../src/shared/roles.js";
import { TEAM_PRESETS, draftsFromPreset } from "../src/shared/team-presets.js";

test("团队预设的成员都能直接建群", () => {
  for (const preset of TEAM_PRESETS) {
    const names = preset.members.map((m) => m.name);
    assert.equal(new Set(names).size, names.length, `${preset.id} 成员重名`);
    assert.equal(preset.members.filter((m) => m.roleIds.includes("host")).length, 1, `${preset.id} 要恰好一位主持人`);
    for (const m of preset.members) {
      for (const id of m.roleIds) assert.ok(BUILTIN_ROLES.some((r) => r.id === id), `${m.name} 的角色 ${id} 不存在`);
      assert.ok(m.model && m.providerId, `${m.name} 缺模型或接入`);
    }
  }
});

test("生信工作室：8 人，只读和写代码的分开，角色卡带上专岗说明", () => {
  const bio = TEAM_PRESETS.find((p) => p.id === "bio-studio")!;
  assert.equal(bio.members.length, 8);
  const by = (n: string) => bio.members.find((m) => m.name === n)!;
  assert.equal(by("Opus-总控").permissionTier, "readonly");
  assert.equal(by("Astra-盲审").permissionTier, "readonly");
  assert.equal(by("Claude-管线").permissionTier, "exec");
  const roles = by("Neon-审图").roleIds.map((id) => BUILTIN_ROLES.find((r) => r.id === id)!);
  const card = composeRoleCard(roles, by("Neon-审图").roleExtra, "Neon-审图");
  assert.match(card, /生信图表验收员/);
  assert.match(card, /P 值/);
  assert.match(card, /只在被 @ 时/);
});

test("套用预设：和已有成员重名时加序号，不改预设本身", () => {
  const bio = TEAM_PRESETS.find((p) => p.id === "bio-studio")!;
  const drafts = draftsFromPreset(bio, ["Opus-总控", "Sonnet-质检"]);
  assert.equal(drafts[0]!.name, "Opus-总控2");
  assert.ok(drafts.some((d) => d.name === "Sonnet-质检2"));
  drafts[0]!.roleIds.push("x");
  assert.deepEqual(bio.members[0]!.roleIds, ["host", "architect"]);
});

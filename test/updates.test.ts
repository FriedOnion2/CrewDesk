import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, findClaude, STDIN_MCP_MIN } from "../src/adapters/claude-bin.js";
import { checkRelease, checkForUpdates, isReleasePage, RELEASES_PAGE } from "../src/hub/updates.js";

test("手动检查区分正式版、测试版、本机领先与查询失败", async () => {
  const check = (appVersion: string, tag_name: string) => checkRelease({ appVersion, fetch: fakeFetch({ tag_name }) });
  assert.equal((await check("0.1.9", "v0.1.10")).status, "newer");
  assert.equal((await check("0.1.10", "v0.1.10")).status, "current");
  assert.equal((await check("0.1.10-local.bge", "v0.1.10")).status, "newer");
  assert.equal((await check("0.1.10+build", "v0.1.10")).status, "current");
  assert.equal((await check("0.1.10", "v0.1.9")).status, "ahead");
  const appVersion = "0.1.9";
  for (const body of [{}, { tag_name:"bad" }, { tag_name:"v0.2.0", draft:true }, { tag_name:"v0.2.0", prerelease:true }]) {
    assert.equal((await checkRelease({ appVersion, fetch:fakeFetch(body) })).status, "error");
  }
  assert.deepEqual(await checkRelease({ appVersion, fetch:fakeFetch({},429) }), { status:"error", reason:"limit", url:RELEASES_PAGE });
  assert.deepEqual(await checkRelease({ appVersion, fetch:async () => { throw Error("offline"); } }), { status:"error", reason:"network", url:RELEASES_PAGE });
});

test("版本比较只看数字段", () => {
  assert.ok(compareVersions("0.1.10", "0.1.9") > 0);
  assert.ok(compareVersions("2.1.311", STDIN_MCP_MIN) < 0);
  assert.equal(compareVersions("2.1.337", "2.1.337"), 0);
  assert.ok(compareVersions("1.0", "1.0.1") < 0);
});

function fakeFetch(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

test("GitHub 上有更新的版本才提示，链接只放行发布页", async () => {
  const newer = await checkForUpdates({
    appVersion: "0.1.9",
    fetch: fakeFetch({ tag_name: "v0.1.10", html_url: `${RELEASES_PAGE}/tag/v0.1.10` }),
  });
  assert.equal(newer.length, 1);
  assert.match(newer[0]!.text, /v0\.1\.10/);
  assert.equal(newer[0]!.action?.url, `${RELEASES_PAGE}/tag/v0.1.10`);

  const odd = await checkForUpdates({ appVersion: "0.1.9", fetch: fakeFetch({ tag_name: "v0.2.0", html_url: "https://evil.example/x" }) });
  assert.equal(odd[0]!.action?.url, RELEASES_PAGE);

  // 改名前的地址也放行（GitHub 会跳过去），别的站一律不放
  assert.ok(isReleasePage("https://github.com/FriedOnion2/ai-workgroup/releases/tag/v0.1.10"));
  assert.ok(isReleasePage(`${RELEASES_PAGE}/tag/v0.1.11`));
  assert.ok(!isReleasePage("https://github.com/FriedOnion2/CrewDesk/releases.evil.example"));
  assert.ok(!isReleasePage("https://evil.example/FriedOnion2/CrewDesk/releases"));

  assert.deepEqual(await checkForUpdates({ appVersion: "0.1.9", fetch: fakeFetch({ tag_name: "v0.1.9" }) }), []);
  assert.deepEqual(await checkForUpdates({ appVersion: "0.1.9", fetch: fakeFetch({ tag_name: "v0.3.0", prerelease: true }) }), []);
  assert.deepEqual(await checkForUpdates({ appVersion: "0.1.9", fetch: fakeFetch({}, 403) }), []);
  const offline = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  assert.deepEqual(await checkForUpdates({ appVersion: "0.1.9", fetch: offline }), []);
});

test("Claude Code 旧到要走兼容方式才提示 claude update；稍旧一点或没装都不提示", async () => {
  const none = fakeFetch({ tag_name: "v0.0.1" });
  const old = await checkForUpdates({
    appVersion: "0.1.9",
    fetch: none,
    claude: async () => ({ path: "claude.exe", version: "2.1.311", wanted: "2.1.337", legacyMcp: true, how: "PATH" }),
  });
  assert.equal(old.length, 1);
  assert.equal(old[0]!.command, "claude update");
  assert.match(old[0]!.text, /2\.1\.311.*2\.1\.326.*兼容方式/);

  const fresh = await checkForUpdates({
    appVersion: "0.1.9",
    fetch: none,
    claude: async () => ({ path: "claude.exe", version: "2.1.332", wanted: "2.1.337", legacyMcp: false, how: "PATH" }),
  });
  assert.deepEqual(fresh, []);

  const missing = await checkForUpdates({
    appVersion: "0.1.9",
    fetch: none,
    claude: async () => {
      throw new Error("没找到 Claude Code");
    },
  });
  assert.deepEqual(missing, []);
});

test("找本机 claude：AIWG_CLAUDE_BIN 优先；读不到版本就按旧版走命令行传 MCP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aiwg-cc-"));
  const fake = join(dir, process.platform === "win32" ? "claude.exe" : "claude");
  writeFileSync(fake, "not really an exe");
  const prev = process.env.AIWG_CLAUDE_BIN;
  process.env.AIWG_CLAUDE_BIN = fake;
  try {
    const cc = await findClaude(true);
    assert.equal(cc.path, fake);
    assert.equal(cc.how, "AIWG_CLAUDE_BIN");
    assert.equal(cc.version, null);
    assert.equal(cc.legacyMcp, true);
    assert.match(cc.wanted ?? "", /^\d+\.\d+\.\d+$/);
  } finally {
    if (prev === undefined) delete process.env.AIWG_CLAUDE_BIN;
    else process.env.AIWG_CLAUDE_BIN = prev;
    await findClaude(true).catch(() => undefined);
  }
});

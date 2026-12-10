import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BARE_PATH_SOURCE, codeLooksLikePath } from "../src/shared/paths.js";
import { resolveMentioned, stripLineSuffix } from "../src/hub/files.js";

test("行内代码像不像路径", () => {
  for (const s of ["src/pages/Login.tsx", "SPEC.md", "./out/", "src/auth", "C:\\proj\\a.md", "a.ts:42", "src/a.ts:42:7", "docs/x.md#L3-L9", "package.json"]) {
    assert.ok(codeLooksLikePath(s), s);
  }
  for (const s of ["npm test", "foo()", "a = b", "--force", "https://x.dev/a.js", ".env", "x", "src/**", "{a,b}", "README", "$HOME/x"]) {
    assert.ok(!codeLooksLikePath(s), s);
  }
});

test("正文里的路径：要有目录和扩展名", () => {
  const find = (text: string) => [...text.matchAll(new RegExp(BARE_PATH_SOURCE, "g"))].map((m) => m.groups!.path);
  assert.deepEqual(find("auth 拆到 src/auth/session.ts，sync 留在 src/store/index.ts。"), ["src/auth/session.ts", "src/store/index.ts"]);
  assert.deepEqual(find("改了 C:\\proj\\src\\a.ts:12 这一行"), ["C:\\proj\\src\\a.ts:12"]);
  assert.deepEqual(find("用 Node.js 跑 v0.1.9，看 example.com 和 a.b"), []);
  assert.deepEqual(find("see ./scripts/run.ps1."), ["./scripts/run.ps1"]);
});

test("解析提到的路径：先按成员工作目录，再按项目目录；不存在或在外面的给 null", async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "aiwg-mention-")));
  const proj = join(base, "proj");
  const wt = join(base, "wt");
  const outside = join(base, "outside");
  for (const d of [join(proj, "src"), join(wt, "src"), outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, "src", "a.ts"), "main");
  writeFileSync(join(proj, "SPEC.md"), "spec");
  writeFileSync(join(wt, "src", "a.ts"), "branch");
  writeFileSync(join(wt, "src", "new.ts"), "only in branch");
  writeFileSync(join(outside, "secret.txt"), "no");
  const roots = [proj, wt];

  assert.equal(stripLineSuffix("src/a.ts:12:3"), "src/a.ts");
  assert.equal(await resolveMentioned("src/a.ts:12", [wt, proj], roots), join(wt, "src", "a.ts"));
  assert.equal(await resolveMentioned("src/a.ts", [proj], roots), join(proj, "src", "a.ts"));
  assert.equal(await resolveMentioned("SPEC.md", [wt, proj], roots), join(proj, "SPEC.md"));
  assert.equal(await resolveMentioned("src/new.ts", [wt, proj], roots), join(wt, "src", "new.ts"));
  assert.equal(await resolveMentioned("src/nope.ts", [wt, proj], roots), null);
  assert.equal(await resolveMentioned("../outside/secret.txt", [proj], roots), null);
  assert.equal(await resolveMentioned(join(outside, "secret.txt"), [proj], roots), null);
});

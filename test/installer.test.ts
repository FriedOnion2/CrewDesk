import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolvePackage, downloadPackage, IdleWindow } from "../src/main/update-download.js";
import { Installer } from "../src/main/installer.js";

test("更新只接受指定版本、来源、架构、安装类型和 SHA-256", async () => {
  const controller = new AbortController();
  const body = "crew";
  const digest = "sha256:" + createHash("sha256").update(body).digest("hex");
  const assets = ["CrewDesk-Setup-0.1.51.exe", "CrewDesk-0.1.51-portable.exe", "CrewDesk-0.1.51-win-x64.zip"].map(
    (name) => ({
      name,
      digest,
      size: body.length,
      state: "uploaded",
      browser_download_url: "https://github.com/FriedOnion2/CrewDesk/releases/download/v0.1.51/" + name,
    }),
  );
  const request = async () => Response.json({ tag_name: "v0.1.51", draft: false, prerelease: false, assets });
  const resolve = (kind: "setup" | "portable" | "unpacked", ver = "0.1.51", cur = "0.1.50") =>
    resolvePackage(ver, cur, kind, controller.signal, request);
  for (const [i, kind] of (["setup", "portable", "unpacked"] as const).entries())
    assert.equal((await resolve(kind)).name, assets[i]!.name);
  await assert.rejects(resolve("setup", "0.1.49"));
  await assert.rejects(resolve("setup", "0.1.51", "0.1.52"));
  const info = await resolve("setup");
  assets[0]!.digest = "";
  await assert.rejects(resolve("setup"));
  assets[0]!.digest = digest;
  assets[0]!.browser_download_url = "https://example.com/asset";
  await assert.rejects(resolve("setup"));
  const dir = mkdtempSync(join(tmpdir(), "crew-update-test-"));
  try {
    const write = (text: string) =>
      downloadPackage(
        info,
        join(dir, text),
        controller.signal,
        () => {},
        async () => new Response(text),
      );
    await write(body);
    assert.equal(readFileSync(join(dir, body), "utf8"), body);
    for (const text of ["bad!", "short", "a"]) await assert.rejects(write(text));
    controller.abort();
    await assert.rejects(write("stop"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("更新前连续空闲十秒，新任务会重置倒计时", () => {
  const gate = new IdleWindow();
  assert.equal(gate.remaining(false, 0), 10);
  assert.equal(gate.remaining(false, 9999), 1);
  assert.equal(gate.remaining(true, 10000), 10);
  assert.equal(gate.remaining(false, 12000), 10);
  assert.equal(gate.remaining(false, 22000), 0);
});

test("取消更新不会退出或重新触发安装", async () => {
  const installer = new Installer({
    data: tmpdir(),
    current: "0.1.50",
    packaged: false,
    blocker: () => undefined,
    notify: () => {},
    quit: () => assert.fail(),
  });
  installer.start("0.1.51");
  installer.cancel();
  await new Promise((r) => setImmediate(r));
  assert.equal(installer.state.phase, "idle");
});

test("Windows 更新助手独立等待父进程退出，拒绝等待期间被替换的包", { skip: process.platform !== "win32" }, async () => {
  const work = mkdtempSync(join(tmpdir(), "crew-helper-"));
  try {
    const data = join(work, "中文 data");
    mkdirSync(data);
    writeFileSync(join(data, "hub.db"), "keep");
    const file = join(work, "update.exe");
    writeFileSync(file, "fixture");
    const digest = createHash("sha256").update("fixture").digest("hex");
    const plan = { kind: "portable", version: "0.1.50", file, digest, work, data, target: join(work, "missing.exe") };
    const helper = "out/updater/CrewDeskUpdater.exe";
    if (!existsSync(helper)) execFileSync(process.execPath, ["build/updater.mjs"]);
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
     import {prepareHelper} from "./src/main/update-helper.ts";
     import {existsSync,writeFileSync} from "node:fs";
     import {join} from "node:path";
     const plan=JSON.parse(process.env.TEST_CREW_PLAN);
     const child=prepareHelper(plan,"out/updater/CrewDeskUpdater.exe");
     child.unref();
     for(let i=0;i<200;i++){
       if(existsSync(join(plan.work,"ready"))){
         writeFileSync(plan.file,"tampered");
         writeFileSync(join(plan.work,"commit"),"ok");
         process.exit(0);
       }
       if(child.exitCode!==null)break;
       await new Promise(r=>setTimeout(r,50));
     }
     process.exit(1);
   `,
      ],
      { env: { ...process.env, TEST_CREW_PLAN: JSON.stringify(plan) }, timeout: 18000 },
    );
    const error = join(data, "update-error.txt");
    for (let i = 0; i < 100 && !existsSync(error); i++) await sleep(50);
    assert.match(readFileSync(error, "utf8"), /SHA256/);
    assert.equal(readFileSync(join(data, "hub.db"), "utf8"), "keep");
    assert.equal(existsSync(plan.target), false);
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
});

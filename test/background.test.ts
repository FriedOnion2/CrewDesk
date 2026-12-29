import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync } from "node:fs";
import { Background } from "../src/hub/background.js";
import { Store } from "../src/hub/store.js";
import { waitFor } from "./fake-adapter.js";
test("background jobs survive service shutdown, report exit and cancel separately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-jobs-"));
  const file = join(dir, "db");
  let store = new Store(file);
  let reports = 0,
    count = 0;
  const open = () =>
    new Background(
      store,
      join(dir, "jobs"),
      () => {},
      (rows, done) => {
        reports++;
        count = rows.length;
        done();
        return true;
      },
    );
  let bg = open();
  try {
    const input = {
      title: "A",
      exe: process.execPath,
      args: ["-e", "console.log('tail');setTimeout(()=>process.exit(7),500)"],
      topicId: "t",
      memberId: "m",
      minutes: 1,
    };
    const a = bg.launch("g", dir, input);
    assert.throws(() => bg.launch("g", dir, input), /同名/);
    const b = bg.launch("g", dir, {
      ...input,
      title: "B",
      args: ["-e", "process.exit(0)"],
    });
    const c = bg.launch("g", dir, {
      ...input,
      title: "C",
      args: ["-e", "setTimeout(()=>{},15000)"],
    });
    bg.cancel("g", c);
    assert.ok(bg.active);
    bg.close();
    store.close();
    store = new Store(file);
    bg = open();
    bg.start();
    await waitFor(() => reports > 0, 18000);
    assert.equal(count, 2);
    const state = (id: string) => bg.list("g").find((j) => j.id === id)!;
    assert.equal(state(a).code, 7);
    assert.equal(state(b).status, "success");
    assert.equal(state(c).status, "cancelled");
    assert.match(bg.log("g", a), /tail/);
    assert.equal(bg.log("other", a), "");
    assert.ok(!bg.active);
    bg.close();
    store.close();
    store = new Store(file);
    bg = open();
    await bg.tick();
    assert.equal(reports, 1);
  } finally {
    bg.close();
    store.close();
  }
});

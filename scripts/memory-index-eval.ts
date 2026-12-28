// Local synthetic benchmark. No account, production data or network required.
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/hub/store.js";
import { bundledBge } from "../src/hub/bge-worker.js";
import { localEmbedder, searchTaskMemory } from "../src/hub/memory-search.js";

const dir = mkdtempSync(join(tmpdir(), "crew-index-eval-"));
const bge = bundledBge(resolve(process.argv[2]!), process.argv[3] ? resolve(process.argv[3]) : undefined)!;
try {
  for (const name of ["full", "hard"]) {
    const [docs, queries] = JSON.parse(readFileSync("test/fixtures/recall/" + name + ".json", "utf8")) as [
      string[],
      string[][],
    ];
    const path = join(dir, name + ".db");
    let db = new Store(path);
    const scope = { groupId: "g", topicId: "t", exclude: new Set<number>() };
    const ids = docs.map(
      (text) =>
        db.appendEvent({
          groupId: "g",
          topicId: "t",
          memberId: null,
          kind: "message",
          payload: { text, mentions: [] },
          rootId: null,
          hops: 0,
        }).id,
    );
    for (const [i, qs] of queries.entries()) {
      db.close();
      db = new Store(path);
      let embedded = 0,
        reused = 0;
      const embed = localEmbedder(undefined, db, undefined, async (input) => {
        embedded += input.length;
        return bge.infer(input);
      })!;
      const times: number[] = [],
        ranks: number[] = [],
        counts: number[] = [],
        weak: number[] = [];
      for (const [j, q] of qs.entries()) {
        const t = performance.now();
        const result = await searchTaskMemory(db, scope, "a", q, 4, embed, {
          engine: "fixture-v1",
          report: (s) => {
            reused += s.reused;
            if (s.weak) weak.push(j);
          },
        });
        if (!result.semantic) throw Error("unexpected fallback: " + q);
        ranks.push(result.facts.findIndex((f) => f.id === ids[j]) + 1);
        counts.push(result.facts.length);
        times.push(Math.round(performance.now() - t));
      }
      console.log(JSON.stringify({ name, i, ranks, counts, weak, times, embedded, reused }));
    }
    db.close();
  }
} finally {
  bge.close();
  rmSync(dir, { recursive: true, force: true });
}

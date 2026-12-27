import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Batch } from "./memory-search.js";

/** A packaged, local-only runtime. Never run scripts from the project or the model directory. */
export function bundledBge(resources: string) {
  const root = join(resources, "bge-runtime");
  const execPath = join(root, "node.exe");
  const entry = join(root, "bge-worker.mjs");
  if (!existsSync(execPath) || !existsSync(entry)) return;
  let child: ChildProcess | undefined;
  let idle: NodeJS.Timeout | undefined;
  let closed = false;
  let queue = Promise.resolve();
  function stop() {
    clearTimeout(idle);
    const current = child;
    child = undefined;
    current?.kill();
  }
  function run(input: string[]): Promise<Batch> {
    if (closed) throw Error("Embedding worker closed");
    clearTimeout(idle);
    const proc = (child ??= fork(entry, [], {
      cwd: root,
      execPath,
      execArgv: [],
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: {
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: process.env.USERPROFILE,
        TEMP: process.env.TEMP,
        OLLAMA_MODELS: process.env.OLLAMA_MODELS,
      },
    }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(fail, 20000);
      function clear() {
        clearTimeout(timer);
        proc.off("message", done);
        proc.off("exit", fail);
        proc.off("error", fail);
      }
      function fail() {
        clear();
        if (child === proc) stop();
        reject(Error("Local BGE inference failed"));
      }
      function done(result: Batch) {
        if (!Array.isArray(result?.embeddings)) return fail();
        clear();
        idle = setTimeout(stop, 120000);
        idle.unref();
        resolve(result);
      }
      proc.once("message", done);
      proc.once("exit", fail);
      proc.once("error", fail);
      proc.send(input, (e) => {
        if (e && child === proc) fail();
      });
    });
  }
  return {
    infer(input: string[]) {
      const result = queue.then(() => run(input));
      queue = result.then(
        () => {},
        () => {},
      );
      return result;
    },
    close() {
      closed = true;
      stop();
    },
  };
}

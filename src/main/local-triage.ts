import { fork, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";

// Evaluated only by the app's pinned offline Node + llama.cpp pack.
// No tool calls, network, shell, project paths or user prose enter this worker.
const worker = `
import {getLlama,LlamaChatSession} from "node-llama-cpp";
process.on("disconnect",()=>process.exit(0));
const llama=await getLlama({gpu:false,build:"never",skipDownload:true,progressLogs:false});
const model=await llama.loadModel({modelPath:process.env.CREW_QWEN});
const ctx=await model.createContext({contextSize:1024,threads:4});
const grammar=await llama.createGrammarForJsonSchema({type:"object",properties:{next:{enum:["restore","regenerate","compare","review"]}}});
process.on("message",async facts=>{
 const seq=ctx.getSequence();
 try{
 const session=new LlamaChatSession({contextSequence:seq,systemPrompt:"You triage delivery checks. Follow these exact mappings: missing -> restore, broken -> regenerate, changed -> compare, no problems -> review. Return JSON only."});
 const answer=await session.prompt("Issues: "+(Object.entries(facts).filter(([k,v])=>k!=="passed"&&v>0).map(([k,v])=>v+" "+k+" files").join(", ")||"no problems")+". Pick the corresponding action.",{grammar,maxTokens:40,temperature:0});
 process.send({next:JSON.parse(answer).next,input:seq.tokenMeter.usedInputTokens,output:seq.tokenMeter.usedOutputTokens});
 }catch{process.send({})}finally{seq.dispose()}
});
`;
export type Findings = {
  missing: number;
  broken: number;
  changed: number;
  passed: number;
};
export type Advice = {
  next: "restore" | "regenerate" | "compare" | "review";
  input: number;
  output: number;
};
export async function startTriage(root: string, model: string) {
  const entry = join(root, "triage.mjs");
  await writeFile(entry, worker, { flag: "wx" });
  let child: ChildProcess | undefined,
    idle: NodeJS.Timeout | undefined,
    busy = false,
    closed = false;
  function stop() {
    clearTimeout(idle);
    const p = child;
    child = undefined;
    p?.kill();
  }
  return {
    close() {
      closed = true;
      stop();
    },
    async infer(facts: Findings): Promise<Advice | undefined> {
      if (busy || closed) return;
      busy = true;
      clearTimeout(idle);
      try {
        const p = (child ??= fork(entry, [], {
          cwd: root,
          execPath: join(root, "node.exe"),
          execArgv: [],
          windowsHide: true,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          env: {
            SystemRoot: process.env.SystemRoot,
            USERPROFILE: process.env.USERPROFILE,
            TEMP: process.env.TEMP,
            CREW_QWEN: model,
          },
        }));
        return await new Promise<Advice | undefined>((resolve) => {
          const timeout = setTimeout(fail, 30000);
          function cleanup() {
            clearTimeout(timeout);
            p.off("exit", fail);
            p.off("error", fail);
            p.off("message", done);
          }
          function fail() {
            cleanup();
            if (child === p) stop();
            resolve(undefined);
          }
          function done(r: Advice) {
            cleanup();
            idle = setTimeout(stop, 90000);
            idle.unref();
            const keys = {
              restore: facts.missing,
              regenerate: facts.broken,
              compare: facts.changed,
              review: !(facts.missing || facts.changed || facts.broken),
            };
            resolve(
              r &&
                Object.hasOwn(keys, r.next) &&
                keys[r.next] &&
                Number.isSafeInteger(r.input) &&
                Number.isSafeInteger(r.output)
                ? r
                : undefined,
            );
          }
          p.once("exit", fail);
          p.once("error", fail);
          p.once("message", done);
          p.send(
            {
              passed: facts.passed,
              missing: facts.missing,
              broken: facts.broken,
              changed: facts.changed,
            },
            (e) => {
              if (e && child === p) fail();
            },
          );
        });
      } finally {
        busy = false;
      }
    },
  };
}

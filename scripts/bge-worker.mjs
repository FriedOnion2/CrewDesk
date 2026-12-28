// Optional packaged worker. Only IPC with its parent, no network or auto-download.
import { getLlama } from "node-llama-cpp";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function ollamaFile() {
  const base = process.env.OLLAMA_MODELS || join(homedir(), ".ollama", "models");
  const manifest = JSON.parse(readFileSync(join(base, "manifests/registry.ollama.ai/library/bge-m3/latest"), "utf8"));
  const digest = manifest.layers.find((layer) => layer.mediaType === "application/vnd.ollama.image.model")?.digest;
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw Error("Missing BGE-M3 model");
  return join(base, "blobs", digest.replace(":", "-"));
}
const llama = await getLlama({ gpu: false, build: "never", skipDownload: true, progressLogs: false });
const model = await llama.loadModel({ modelPath: process.env.AIWG_BGE_FILE || ollamaFile() });
const ctx = await model.createEmbeddingContext({ contextSize: 1536, threads: 6 });
process.on("disconnect", () => process.exit(0));
process.on("message", async (texts) => {
  const embeddings = [];
  let tokens = 0;
  try {
    if (!Array.isArray(texts) || texts.length > 41) throw Error("Invalid batch");
    for (const text of texts) {
      if (typeof text !== "string" || text.length > 400) throw Error("Invalid excerpt");
      tokens += ctx.calculateInputLength(text);
      embeddings.push(Array.from((await ctx.getEmbeddingFor(text)).vector));
    }
    process.send({ embeddings, prompt_eval_count: tokens });
  } catch {
    process.send({ failed: true });
  }
});

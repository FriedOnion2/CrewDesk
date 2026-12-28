import { useEffect, useRef, useState } from "react";
import { tr } from "../../../shared/i18n.js";
import type { MemoryState } from "../../../shared/types.js";
import { bridge } from "../bridge";

export function MemoryEngine({ id, enabled }: { id: string; enabled: boolean }) {
  const [state, set] = useState<MemoryState>();
  const [error, fail] = useState("");
  const seq = useRef(0);
  const refresh = async (action: "status" | "test" | "install" | "cancel") => {
    const n = ++seq.current;
    try {
      const data = await bridge.modelPack(id, action);
      if (seq.current === n) {
        set(data);
        fail("");
      }
    } catch (e) {
      if (seq.current === n) fail(String(e));
    }
  };
  useEffect(() => {
    void refresh("status");
    return () => {
      seq.current++;
    };
  }, [id, enabled]);
  useEffect(() => {
    if (!state?.busy) return;
    const timer = setInterval(() => void refresh("status"), 800);
    return () => clearInterval(timer);
  }, [state?.busy, id]);
  if (!state) return error ? <p className="hint">{error}</p> : null;
  const ready = state.engine === "pack";
  const label = ready
    ? tr("独立模型包", "Model pack")
    : state.engine === "bundled"
      ? tr("随包引擎", "Bundled runtime")
      : "Ollama";
  return (
    <section className="memory-engine">
      <div>
        <strong>BGE-M3 · {label}</strong>
        <span className="grow" />
        {state.busy ? (
          <button className="btn sm" onClick={() => void refresh("cancel")}>
            {tr("取消", "Cancel")}
          </button>
        ) : (
          <>
            <button className="btn sm" onClick={() => void refresh("test")}>
              {tr("运行自检", "Test engine")}
            </button>
            {(!ready || (!state.online && state.message)) && (
              <button className="btn sm primary" onClick={() => void refresh("install")}>
                {ready ? tr("修复安装", "Repair") : tr("一键安装", "Install")}
              </button>
            )}
          </>
        )}
      </div>
      {!ready && (
        <p className="hint">
          {tr(
            "独立包供所有群共用，仅在本机推理。通过 GitHub 下载 92 MB 引擎，若无匹配权重另下载 1.16 GB。",
            "Shared across groups. Local inference only. Downloads a 92 MB runtime from GitHub and 1.16 GB of weights if needed.",
          )}
        </p>
      )}
      <p className="hint" role="status">
        {error || state.message || tr("尚未自检", "Not tested yet")}
        {state.busy && state.percent > 0 ? " · " + state.percent + "%" : ""}
      </p>
      {state.busy && state.percent > 0 && <progress max="100" value={state.percent} />}
      <p className="hint">
        {enabled
          ? tr(
              `本群索引 ${state.chunks} 段 · 本次启动查询 ${state.searches} 次 · 语义排序 ${state.semantic} 次 · 弱匹配 ${state.weak} 次 · 失败回退 ${state.fallback} 次 · 复用 ${state.reused} 段`,
              `Indexed chunks: ${state.chunks}. This session: ${state.searches} searches, ${state.semantic} semantic, ${state.weak} weak, ${state.fallback} fallbacks, ${state.reused} chunks reused.`,
            )
          : tr("本群已关闭语义检索，仅使用关键词。", "Keyword only for this group.")}
      </p>
    </section>
  );
}

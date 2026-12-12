// 导入 / 编辑 API 接入：粘贴连接信息自动填入，或手填名字、Base URL、Key；识别只查免费的模型列表，测试连接才发真实请求。
import { useMemo, useState, type ClipboardEvent } from "react";
import {
  API_DEFAULTS,
  API_KIND_LABEL,
  cleanBaseUrl, sameApiRoot,
  guessVendor,
  parseConnectionBlob,
  type ApiDetectResult,
  type ApiKind,
  type ApiModel,
  type ApiTestResult,
  type ToolSupport,
} from "../../../../shared/api-providers.js";
import type { ProviderView } from "../../../../shared/types.js";
import { hub, toast } from "../../actions";
import { cx } from "../../util";
import { Badge, Modal, Segmented } from "../common";
import { IAlert, ICheck, ISearch, ISpinner } from "../icons";

const TOOL_LABEL: Record<ToolSupport, string> = { yes: "支持工具调用", accepted: "接受工具参数", no: "只聊天" };

export function ApiImportModal({ editing, onClose }: { editing?: ProviderView; onClose: () => void }) {
  const api = editing?.api;
  const [blob, setBlob] = useState("");
  const [blobNote, setBlobNote] = useState<string | null>(null);
  const [vendor, setVendor] = useState(api?.vendor ?? "");
  const [vendorTouched, setVendorTouched] = useState(!!api);
  const [baseUrl, setBaseUrl] = useState(api?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [kind, setKind] = useState<ApiKind>(api?.kind ?? "openai");
  const [detect, setDetect] = useState<ApiDetectResult | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [manual, setManual] = useState(!!api);
  const [manualIds, setManualIds] = useState((editing?.models ?? []).filter((m) => m.source !== "manual").map((m) => m.id).join("\n"));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [testModel, setTestModel] = useState(editing?.models[0]?.id ?? "");
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<ApiTestResult | null>(null);
  const [toolSupport, setToolSupport] = useState<Record<string, ToolSupport>>(api?.toolSupport ?? {});
  const [maxSteps, setMaxSteps] = useState(String(api?.maxSteps ?? API_DEFAULTS.maxSteps));
  const [maxOut, setMaxOut] = useState(api && api.maxOutputTokens ? String(api.maxOutputTokens) : "");
  const [saving, setSaving] = useState(false);

  const detected = detect?.formats.find((f) => f.kind === kind);
  const keyMasked = apiKey.includes("*");

  /** 当前要保存的模型：识别出来并勾选的，或手填的 */
  const models: ApiModel[] = useMemo(() => {
    if (!manual && detected) return detected.models.filter((m) => selected.has(m.id));
    return [...new Set(manualIds.split(/[\s,，]+/).map((s) => s.trim()).filter(Boolean))].map((id) => ({ id }));
  }, [manual, detected, selected, manualIds]);

  const fill = (text: string, from: "box" | "paste"): boolean => {
    const p = parseConnectionBlob(text);
    if (!p) {
      if (from === "box") setBlobNote(text.trim() ? "没认出网址或 Key，可以直接在下面手填" : null);
      return false;
    }
    const got: string[] = [];
    if (p.baseUrl) {
      if (!sameApiRoot(baseUrl, p.baseUrl)) { setApiKey(""); setToolSupport({}); }
      setBaseUrl(p.baseUrl);
      got.push("Base URL");
    }
    if (p.apiKey) {
      setApiKey(p.apiKey);
      got.push("API Key");
    }
    if (p.vendor && !vendorTouched) {
      setVendor(p.vendor);
      got.push("名字");
    }
    if (p.kind) setKind(p.kind);
    if (p.model) setManualIds((cur) => (cur.trim() ? cur : p.model!));
    setDetect(null);
    setTest(null);
    setBlobNote(`已填入：${got.join("、")}${p.apiKey?.includes("*") ? "。注意：这个 Key 打了码，要换成完整的" : ""}`);
    return true;
  };

  /** 往单个输入框里粘贴整段连接信息时，也自动拆开填好 */
  const onPasteField = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/[{\n=]/.test(text) || !/https?:\/\//i.test(text)) return;
    if (fill(text, "paste")) e.preventDefault();
  };

  const runDetect = async () => {
    setDetecting(true);
    setTest(null);
    try {
      const r = await hub("detectApiProvider", { baseUrl, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), ...(editing ? { providerId: editing.id } : {}) });
      setDetect(r);
      if (r.formats.length) {
        const first = r.formats.find((f) => f.kind === kind) ?? r.formats[0]!;
        setKind(first.kind);
        setManual(false);
        const keep = new Set((editing?.models ?? []).map((m) => m.id));
        const pre = first.models.filter((m) => keep.has(m.id));
        setSelected(new Set((pre.length ? pre : first.models.length <= 20 ? first.models : []).map((m) => m.id)));
        setTestModel((cur) => (first.models.some((m) => m.id === cur) ? cur : (first.models[0]?.id ?? "")));
      } else {
        setManual(true);
      }
      if (!vendorTouched && !vendor.trim()) setVendor(guessVendor(cleanBaseUrl(baseUrl)));
    } catch {
      /* 已弹 toast */
    } finally {
      setDetecting(false);
    }
  };

  const switchKind = (k: ApiKind) => {
    setKind(k);
    setTest(null);
    const f = detect?.formats.find((x) => x.kind === k);
    if (f) {
      setSelected(new Set((f.models.length <= 20 ? f.models : []).map((m) => m.id)));
      setTestModel(f.models[0]?.id ?? "");
    }
  };

  const runTest = async () => {
    const model = testModel || models[0]?.id || "";
    if (!model) return toast("先选或填一个模型");
    setTesting(true);
    try {
      const base = detected?.baseUrl ?? baseUrl;
      const r = await hub("testApiProvider", { baseUrl: base, kind, model, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), ...(editing ? { providerId: editing.id } : {}) });
      setTest(r);
      if (r.ok && r.toolSupport) setToolSupport((cur) => ({ ...cur, [model]: r.toolSupport! }));
    } catch {
      /* 已弹 toast */
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const steps = Number(maxSteps);
      const out = maxOut.trim() ? Number(maxOut) : kind === "anthropic" ? API_DEFAULTS.maxOutputTokens : 0;
      await hub("saveApiProvider", {
        ...(editing ? { id: editing.id } : {}),
        vendor: vendor.trim(),
        baseUrl: detected?.baseUrl ?? baseUrl,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        kind,
        models,
        ...(Number.isFinite(steps) && steps > 0 ? { maxSteps: steps } : {}),
        ...(Number.isFinite(out) ? { maxOutputTokens: out } : {}),
        toolSupport,
      });
      toast(editing ? `已保存「${vendor.trim()}」` : `已导入「${vendor.trim()}」，建群或拉人时可以选它的模型了`, "info");
      onClose();
    } catch {
      /* 已弹 toast */
    } finally {
      setSaving(false);
    }
  };

  const shown = detected ? detected.models.filter((m) => !filter.trim() || `${m.id} ${m.label ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase())) : [];
  const needsKey = !!api && !sameApiRoot(api.baseUrl, baseUrl);
  const canDetect = !!cleanBaseUrl(baseUrl) && (!!apiKey.trim() || (!!editing && !needsKey)) && !keyMasked;
  const problem = !vendor.trim()
    ? "给这个接入起个名字"
    : !cleanBaseUrl(baseUrl)
      ? "填 Base URL"
      : needsKey && !apiKey.trim() ? "地址已变化，请重新填写对应站点的 API Key" : !editing && !apiKey.trim()
        ? "填 API Key"
        : keyMasked
          ? "Key 打了码，换成完整的"
          : !models.length
            ? manual || !detected
              ? "识别一下，或手填至少一个模型 id"
              : "至少勾选一个模型"
            : null;

  return (
    <Modal
      wide
      className="api-import"
      title={editing ? `编辑接入：${editing.label}` : "导入 API 模型"}
      subtitle="任意厂商的 OpenAI 兼容（Chat Completions）或 Anthropic 兼容（Messages）接口。应用自己调 API、自己跑工具循环，和本机的 Claude Code、Codex、agy 无关。"
      onClose={onClose}
      footer={
        <>
          <span className={cx("hint grow", problem && "foot-err")}>{problem ?? `将保存 ${models.length} 个模型 · ${API_KIND_LABEL[kind]}`}</span>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!!problem || saving || testing || detecting} onClick={() => void save()}>
            {saving ? "保存中…" : editing ? "保存" : "导入"}
          </button>
        </>
      }
    >
      {!editing && (
        <label className="field">
          <span>粘贴连接信息（可选）</span>
          <textarea
            rows={2}
            className="mono"
            disabled={detecting || testing || saving}
            value={blob}
            placeholder={'{"_type":"newapi_channel_conn","key":"sk-…","url":"https://…"}　或　OPENAI_BASE_URL=…  OPENAI_API_KEY=…'}
            onChange={(e) => {
              setBlob(e.target.value);
              fill(e.target.value, "box");
            }}
          />
          <em className={cx("hint", blobNote?.includes("打了码") && "field-err")}>{blobNote ?? "认得 new-api / one-api 渠道分享的 JSON、.env 里的 KEY=VALUE、或一段带网址和 sk- Key 的文字；也可以直接往下面的框里粘贴。"}</em>
        </label>
      )}

      <div className="api-grid">
        <label className="field">
          <span>名字（通常是厂商名）</span>
          <input
            value={vendor}
            placeholder="DeepSeek、Kimi、通义、GLM、OpenRouter…"
            onChange={(e) => {
              setVendor(e.target.value);
              setVendorTouched(true);
            }}
          />
        </label>
        <label className="field">
          <span>API Key</span>
          <input
            type="password"
            className={cx("mono", keyMasked && "invalid")}
            autoComplete="off"
            spellCheck={false}
            disabled={detecting || testing || saving}
            value={apiKey}
            placeholder={editing && !needsKey ? `已保存（${api?.keyHint}），不改就留空` : "sk-…"}
            onChange={(e) => setApiKey(e.target.value)}
            onPaste={onPasteField}
          />
          {keyMasked ? <em className="field-err">这个 Key 打了码（含 *），请换成完整的 Key</em> : <em className="hint">用系统钥匙串加密保存，界面上只显示后 4 位。</em>}
        </label>
        <label className="field full">
          <span>Base URL</span>
          <div className="row-gap nowrap">
            <input
              className="mono grow"
              disabled={detecting || testing || saving}
              value={baseUrl}
              placeholder="https://api.example.com 或 https://api.example.com/v1"
              onChange={(e) => {
                if (editing && baseUrl.trim() && !sameApiRoot(baseUrl, e.target.value)) { setApiKey(""); setToolSupport({}); }
                setTest(null);
                setBaseUrl(e.target.value);
                setDetect(null);
              }}
              onPaste={onPasteField}
            />
            <button className="btn" disabled={!canDetect || detecting} onClick={() => void runDetect()} title="只请求 GET /models，不花钱">
              {detecting ? <ISpinner size={14} /> : <ISearch size={14} />}
              {detecting ? "识别中…" : "识别"}
            </button>
          </div>
          <em className="hint">末尾有没有 /v1 都行。「识别」只查模型列表（免费），按返回的格式判断是 OpenAI 兼容还是 Anthropic 兼容。</em>
        </label>
      </div>

      {detect && (
        <div className="api-detect">
          {detect.formats.length > 0 ? (
            <div className="inline-alert ok">
              <ICheck size={14} />
              <span>
                识别出 {detect.formats.map((f) => `${API_KIND_LABEL[f.kind]}（${f.models.length} 个模型）`).join("、")}
                {detect.formats.length > 1 && "，两种都支持，选一种用"}
              </span>
            </div>
          ) : (
            <div className="inline-alert warn">
              <IAlert size={14} />
              <span>没识别出来：这家可能没实现 models 接口。手选格式、手填模型 id 也能用，填好后建议点「测试连接」确认。</span>
            </div>
          )}
          <details className="api-attempts">
            <summary>探测记录</summary>
            <ul>
              {detect.attempts.map((a, i) => (
                <li key={i}>
                  <span className="mono">{a.url}</span> · {API_KIND_LABEL[a.kind]} · {a.status ?? "无响应"} · {a.note}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      <div className="field">
        <span>调用格式</span>
        <div className="row-gap">
          <Segmented
            label="调用格式"
            value={kind}
            onChange={switchKind}
            options={(["openai", "anthropic"] as ApiKind[]).map((k) => ({
              value: k,
              label: (
                <span className="seg-inline">
                  {API_KIND_LABEL[k]}
                  {detect?.formats.some((f) => f.kind === k) && <ICheck size={12} />}
                </span>
              ),
              ...(detect ? { title: detect.formats.some((f) => f.kind === k) ? "识别出来支持这种格式" : "没识别出这种格式，也可以手选" } : {}),
            }))}
          />
          {detected && (
            <button className="link-btn" onClick={() => setManual((v) => !v)}>
              {manual ? "用识别出的模型列表" : "改为手填模型 id"}
            </button>
          )}
        </div>
      </div>

      {!manual && detected ? (
        <div className="field">
          <span>
            模型（勾选要用的，{selected.size}/{detected.models.length}）
            <span className="grow" />
            <button className="link-btn" onClick={() => setSelected(new Set([...selected, ...shown.map((m) => m.id)]))}>
              全选{filter.trim() ? "筛出的" : ""}
            </button>
            <button className="link-btn" onClick={() => setSelected(new Set())}>
              全不选
            </button>
          </span>
          {detected.models.length > 8 && <input placeholder="筛选模型…" value={filter} onChange={(e) => setFilter(e.target.value)} />}
          <div className="api-models">
            {shown.map((m) => (
              <label key={m.id} className="api-model">
                <input
                  type="checkbox"
                  checked={selected.has(m.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(m.id);
                    else next.delete(m.id);
                    setSelected(next);
                  }}
                />
                <span className="mono">{m.id}</span>
                {m.label && <span className="mute">{m.label}</span>}
                {m.contextWindow && <span className="mute">{Math.round(m.contextWindow / 1000)}k</span>}
                {toolSupport[m.id] && <Badge tone={toolSupport[m.id] === "no" ? "warn" : "ok"}>{TOOL_LABEL[toolSupport[m.id]!]}</Badge>}
              </label>
            ))}
            {shown.length === 0 && <p className="mute">没有匹配的模型</p>}
          </div>
        </div>
      ) : (
        <label className="field">
          <span>模型 id（每行一个）</span>
          <textarea rows={3} className="mono" value={manualIds} placeholder={"deepseek-chat\ndeepseek-reasoner"} onChange={(e) => setManualIds(e.target.value)} />
        </label>
      )}

      <div className="api-test">
        <div className="row-gap">
          <b>测试连接</b>
          <select value={testModel || models[0]?.id || ""} onChange={(e) => setTestModel(e.target.value)} disabled={!models.length}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
          <button className="btn sm" disabled={testing || !models.length || !canDetect} onClick={() => void runTest()}>
            {testing ? <ISpinner size={14} /> : null}
            {testing ? "测试中…" : "测试连接"}
          </button>
        </div>
        <p className="hint">会向厂商发一条极短的真实请求（几十个 token），<b>消耗少量额度</b>；同时检查这个模型支不支持工具调用，不支持的会成为「只聊天」成员：只能发言，Hub 用它的最终回答代发。</p>
        {test && (
          <div className={cx("inline-alert", test.ok ? (test.toolSupport === "no" ? "warn" : "ok") : "bad")}>
            {test.ok ? <ICheck size={14} /> : <IAlert size={14} />}
            <span>
              {test.message}（{test.latencyMs} ms）{test.reply ? ` 回复：「${test.reply}」` : ""}
            </span>
          </div>
        )}
      </div>

      <details className="api-advanced">
        <summary>高级</summary>
        <div className="api-grid">
          <label className="field">
            <span>每轮最多几步（工具调用来回算一步）</span>
            <input type="number" min={1} max={200} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
          </label>
          <label className="field">
            <span>最大输出 token</span>
            <input type="number" min={0} value={maxOut} placeholder={kind === "anthropic" ? String(API_DEFAULTS.maxOutputTokens) : "不传（厂商默认）"} onChange={(e) => setMaxOut(e.target.value)} />
          </label>
        </div>
      </details>
    </Modal>
  );
}

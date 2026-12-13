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
import { getLang, plural, tr } from "../../../../shared/i18n.js";

const TOOL_LABEL: Record<ToolSupport, string> = {
  yes: tr("支持工具调用", "Tool calls supported"),
  accepted: tr("接受工具参数", "Accepts tool params"),
  no: tr("只聊天", "Chat only"),
};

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
      if (from === "box") setBlobNote(text.trim() ? tr("没认出网址或 Key，可以直接在下面手填", "No URL or key recognized; you can fill them in below") : null);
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
      got.push(tr("名字", "name"));
    }
    if (p.kind) setKind(p.kind);
    if (p.model) setManualIds((cur) => (cur.trim() ? cur : p.model!));
    setDetect(null);
    setTest(null);
    setBlobNote(
      tr(
        `已填入：${got.join("、")}${p.apiKey?.includes("*") ? "。注意：这个 Key 打了码，要换成完整的" : ""}`,
        `Filled in: ${got.join(", ")}${p.apiKey?.includes("*") ? ". Note: this key is masked; replace it with the full key" : ""}`,
      ),
    );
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
    if (!model) return toast(tr("先选或填一个模型", "Pick or enter a model first"));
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
      toast(
        editing
          ? tr(`已保存「${vendor.trim()}」`, `Saved "${vendor.trim()}"`)
          : tr(`已导入「${vendor.trim()}」，建群或拉人时可以选它的模型了`, `Imported "${vendor.trim()}"; its models are now available when creating groups or adding members`),
        "info",
      );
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
    ? tr("给这个接入起个名字", "Give this provider a name")
    : !cleanBaseUrl(baseUrl)
      ? tr("填 Base URL", "Enter the Base URL")
      : needsKey && !apiKey.trim() ? tr("地址已变化，请重新填写对应站点的 API Key", "The URL changed; enter the API key for the new site") : !editing && !apiKey.trim()
        ? tr("填 API Key", "Enter the API key")
        : keyMasked
          ? tr("Key 打了码，换成完整的", "The key is masked; use the full key")
          : !models.length
            ? manual || !detected
              ? tr("识别一下，或手填至少一个模型 id", "Detect, or enter at least one model id")
              : tr("至少勾选一个模型", "Select at least one model")
            : null;

  return (
    <Modal
      wide
      className="api-import"
      title={editing ? tr(`编辑接入：${editing.label}`, `Edit provider: ${editing.label}`) : tr("导入 API 模型", "Import API models")}
      subtitle={tr(
        "任意厂商的 OpenAI 兼容（Chat Completions）或 Anthropic 兼容（Messages）接口。应用自己调 API、自己跑工具循环，和本机的 Claude Code、Codex、agy 无关。",
        "Any vendor's OpenAI-compatible (Chat Completions) or Anthropic-compatible (Messages) endpoint. The app calls the API and runs the tool loop itself, independent of Claude Code, Codex or agy on this machine.",
      )}
      onClose={onClose}
      footer={
        <>
          <span className={cx("hint grow", problem && "foot-err")}>{problem ?? tr(`将保存 ${models.length} 个模型 · ${API_KIND_LABEL[kind]}`, `Will save ${plural(models.length, "model")} · ${API_KIND_LABEL[kind]}`)}</span>
          <button className="btn" onClick={onClose}>
            {tr("取消", "Cancel")}
          </button>
          <button className="btn primary" disabled={!!problem || saving || testing || detecting} onClick={() => void save()}>
            {saving ? tr("保存中…", "Saving…") : editing ? tr("保存", "Save") : tr("导入", "Import")}
          </button>
        </>
      }
    >
      {!editing && (
        <label className="field">
          <span>{tr("粘贴连接信息（可选）", "Paste connection info (optional)")}</span>
          <textarea
            rows={2}
            className="mono"
            disabled={detecting || testing || saving}
            value={blob}
            placeholder={tr(
              '{"_type":"newapi_channel_conn","key":"sk-…","url":"https://…"}　或　OPENAI_BASE_URL=…  OPENAI_API_KEY=…',
              '{"_type":"newapi_channel_conn","key":"sk-…","url":"https://…"}  or  OPENAI_BASE_URL=…  OPENAI_API_KEY=…',
            )}
            onChange={(e) => {
              setBlob(e.target.value);
              fill(e.target.value, "box");
            }}
          />
          <em className={cx("hint", (blobNote?.includes("打了码") || blobNote?.includes("masked")) && "field-err")}>
            {blobNote ??
              tr(
                "认得 new-api / one-api 渠道分享的 JSON、.env 里的 KEY=VALUE、或一段带网址和 sk- Key 的文字；也可以直接往下面的框里粘贴。",
                "Recognizes new-api / one-api channel-share JSON, KEY=VALUE lines from a .env, or any text with a URL and an sk- key. You can also paste straight into the fields below.",
              )}
          </em>
        </label>
      )}

      <div className="api-grid">
        <label className="field">
          <span>{tr("名字（通常是厂商名）", "Name (usually the vendor)")}</span>
          <input
            value={vendor}
            placeholder={tr("DeepSeek、Kimi、通义、GLM、OpenRouter…", "DeepSeek, Kimi, Qwen, GLM, OpenRouter…")}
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
            placeholder={editing && !needsKey ? tr(`已保存（${api?.keyHint}），不改就留空`, `Saved (${api?.keyHint}); leave empty to keep it`) : "sk-…"}
            onChange={(e) => setApiKey(e.target.value)}
            onPaste={onPasteField}
          />
          {keyMasked ? (
            <em className="field-err">{tr("这个 Key 打了码（含 *），请换成完整的 Key", "This key is masked (contains *); please use the full key")}</em>
          ) : (
            <em className="hint">{tr("用系统钥匙串加密保存，界面上只显示后 4 位。", "Stored encrypted in the system keychain; only the last 4 characters are shown.")}</em>
          )}
        </label>
        <label className="field full">
          <span>Base URL</span>
          <div className="row-gap nowrap">
            <input
              className="mono grow"
              disabled={detecting || testing || saving}
              value={baseUrl}
              placeholder={tr("https://api.example.com 或 https://api.example.com/v1", "https://api.example.com or https://api.example.com/v1")}
              onChange={(e) => {
                if (editing && baseUrl.trim() && !sameApiRoot(baseUrl, e.target.value)) { setApiKey(""); setToolSupport({}); }
                setTest(null);
                setBaseUrl(e.target.value);
                setDetect(null);
              }}
              onPaste={onPasteField}
            />
            <button className="btn" disabled={!canDetect || detecting} onClick={() => void runDetect()} title={tr("只请求 GET /models，不花钱", "Only calls GET /models; costs nothing")}>
              {detecting ? <ISpinner size={14} /> : <ISearch size={14} />}
              {detecting ? tr("识别中…", "Detecting…") : tr("识别", "Detect")}
            </button>
          </div>
          <em className="hint">
            {tr(
              "末尾有没有 /v1 都行。「识别」只查模型列表（免费），按返回的格式判断是 OpenAI 兼容还是 Anthropic 兼容。",
              "With or without a trailing /v1 is fine. \"Detect\" only fetches the model list (free) and tells OpenAI-compatible from Anthropic-compatible by the response format.",
            )}
          </em>
        </label>
      </div>

      {detect && (
        <div className="api-detect">
          {detect.formats.length > 0 ? (
            <div className="inline-alert ok">
              <ICheck size={14} />
              <span>
                {getLang() === "en"
                  ? `Detected ${detect.formats.map((f) => `${API_KIND_LABEL[f.kind]} (${plural(f.models.length, "model")})`).join(", ")}`
                  : `识别出 ${detect.formats.map((f) => `${API_KIND_LABEL[f.kind]}（${f.models.length} 个模型）`).join("、")}`}
                {detect.formats.length > 1 && tr("，两种都支持，选一种用", "; both are supported, pick one")}
              </span>
            </div>
          ) : (
            <div className="inline-alert warn">
              <IAlert size={14} />
              <span>
                {tr(
                  "没识别出来：这家可能没实现 models 接口。手选格式、手填模型 id 也能用，填好后建议点「测试连接」确认。",
                  "Nothing detected: this vendor may not implement the models endpoint. You can still pick the format and enter model ids by hand; click \"Test connection\" afterwards to confirm.",
                )}
              </span>
            </div>
          )}
          <details className="api-attempts">
            <summary>{tr("探测记录", "Probe log")}</summary>
            <ul>
              {detect.attempts.map((a, i) => (
                <li key={i}>
                  <span className="mono">{a.url}</span> · {API_KIND_LABEL[a.kind]} · {a.status ?? tr("无响应", "no response")} · {a.note}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      <div className="field">
        <span>{tr("调用格式", "API format")}</span>
        <div className="row-gap">
          <Segmented
            label={tr("调用格式", "API format")}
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
              ...(detect ? { title: detect.formats.some((f) => f.kind === k)
                    ? tr("识别出来支持这种格式", "Detected support for this format")
                    : tr("没识别出这种格式，也可以手选", "This format wasn't detected; you can still pick it") } : {}),
            }))}
          />
          {detected && (
            <button className="link-btn" onClick={() => setManual((v) => !v)}>
              {manual ? tr("用识别出的模型列表", "Use the detected model list") : tr("改为手填模型 id", "Enter model ids by hand")}
            </button>
          )}
        </div>
      </div>

      {!manual && detected ? (
        <div className="field">
          <span>
            {tr(`模型（勾选要用的，${selected.size}/${detected.models.length}）`, `Models (check the ones to use, ${selected.size}/${detected.models.length})`)}
            <span className="grow" />
            <button className="link-btn" onClick={() => setSelected(new Set([...selected, ...shown.map((m) => m.id)]))}>
              {filter.trim() ? tr("全选筛出的", "Select filtered") : tr("全选", "Select all")}
            </button>
            <button className="link-btn" onClick={() => setSelected(new Set())}>
              {tr("全不选", "Select none")}
            </button>
          </span>
          {detected.models.length > 8 && <input placeholder={tr("筛选模型…", "Filter models…")} value={filter} onChange={(e) => setFilter(e.target.value)} />}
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
            {shown.length === 0 && <p className="mute">{tr("没有匹配的模型", "No matching models")}</p>}
          </div>
        </div>
      ) : (
        <label className="field">
          <span>{tr("模型 id（每行一个）", "Model ids (one per line)")}</span>
          <textarea rows={3} className="mono" value={manualIds} placeholder={"deepseek-chat\ndeepseek-reasoner"} onChange={(e) => setManualIds(e.target.value)} />
        </label>
      )}

      <div className="api-test">
        <div className="row-gap">
          <b>{tr("测试连接", "Test connection")}</b>
          <select value={testModel || models[0]?.id || ""} onChange={(e) => setTestModel(e.target.value)} disabled={!models.length}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
          <button className="btn sm" disabled={testing || !models.length || !canDetect} onClick={() => void runTest()}>
            {testing ? <ISpinner size={14} /> : null}
            {testing ? tr("测试中…", "Testing…") : tr("测试连接", "Test connection")}
          </button>
        </div>
        {getLang() === "en" ? (
          <p className="hint">
            Sends one very short real request to the vendor (a few dozen tokens), which <b>uses a little quota</b>. It also checks whether the model supports tool calls; models that don't become "chat only" members: they can only talk, and the Hub auto-posts their final answer.
          </p>
        ) : (
          <p className="hint">会向厂商发一条极短的真实请求（几十个 token），<b>消耗少量额度</b>；同时检查这个模型支不支持工具调用，不支持的会成为「只聊天」成员：只能发言，Hub 用它的最终回答代发。</p>
        )}
        {test && (
          <div className={cx("inline-alert", test.ok ? (test.toolSupport === "no" ? "warn" : "ok") : "bad")}>
            {test.ok ? <ICheck size={14} /> : <IAlert size={14} />}
            <span>
              {test.message}
              {tr(`（${test.latencyMs} ms）`, ` (${test.latencyMs} ms)`)}
              {test.reply ? tr(` 回复：「${test.reply}」`, ` Reply: "${test.reply}"`) : ""}
            </span>
          </div>
        )}
      </div>

      <details className="api-advanced">
        <summary>{tr("高级", "Advanced")}</summary>
        <div className="api-grid">
          <label className="field">
            <span>{tr("每轮最多几步（工具调用来回算一步）", "Max steps per turn (each tool call round trip counts as one)")}</span>
            <input type="number" min={1} max={200} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
          </label>
          <label className="field">
            <span>{tr("最大输出 token", "Max output tokens")}</span>
            <input type="number" min={0} value={maxOut} placeholder={kind === "anthropic" ? String(API_DEFAULTS.maxOutputTokens) : tr("不传（厂商默认）", "Not sent (vendor default)")} onChange={(e) => setMaxOut(e.target.value)} />
          </label>
        </div>
      </details>
    </Modal>
  );
}

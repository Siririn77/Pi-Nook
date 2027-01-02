import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCircleCheck,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServer,
  IconSettings,
} from "@tabler/icons-react";
import { ModalShell } from "./ModalShell";
import { HarnessSelect } from "./HarnessSelect";
import { Toggle } from "./ui";
import { useApp } from "../state/store";
import { detectModelModalities } from "../lib/model-modalities";
import type {
  LlmProviderInfo,
  LlmProviderListResult,
  LlmProviderModelInfo,
  LlmProviderModelModalityOverrides,
  LlmProviderPresetInfo,
  LlmProviderTestResult,
} from "../types";

type AuthMode = "api_key" | "env" | "custom" | "local";
type ModalityKey = "image" | "audio" | "video";
type ModalityEdit = LlmProviderModelModalityOverrides | "auto";

const MODALITY_ROWS: Array<{ key: ModalityKey; label: string }> = [
  { key: "image", label: "Images" },
  { key: "audio", label: "Audio" },
  { key: "video", label: "Video" },
];

function modalitySourceLabel(source: LlmProviderModelInfo["modalitiesSource"]): string {
  if (source === "explicit") return "Manual";
  if (source === "metadata") return "Model metadata";
  if (source === "mixed") return "Mixed";
  return "Auto-detected";
}

function modalitySourceTitle(source: LlmProviderModelInfo["modalitiesSource"]): string {
  if (source === "explicit") return "Explicit override saved for this model";
  if (source === "metadata") return "Loaded from models.json metadata";
  if (source === "mixed") return "Combination of explicit overrides, models.json metadata and auto-detection";
  return "Automatically detected from the model id and name";
}

function resolveUiModalities(
  item: LlmProviderModelInfo | undefined,
  edit: ModalityEdit | undefined,
): {
  modalities: LlmProviderModelModalityOverrides;
  source: NonNullable<LlmProviderModelInfo["modalitiesSource"]>;
  canReset: boolean;
} {
  if (edit && edit !== "auto") {
    return { modalities: { ...edit }, source: "explicit", canReset: true };
  }
  if (edit === "auto") {
    const detection = detectModelModalities(item?.id || "", { name: item?.name });
    return {
      modalities: {
        image: detection.modalities.image,
        audio: detection.modalities.audio,
        video: detection.modalities.video,
      },
      source: "detected",
      canReset: false,
    };
  }
  if (item?.modalities) {
    return {
      modalities: {
        image: item.modalities.image,
        audio: item.modalities.audio,
        video: item.modalities.video,
      },
      source: item.modalitiesSource || "detected",
      canReset: Boolean(item.modalityOverrides),
    };
  }
  const detection = detectModelModalities(item?.id || "", { name: item?.name });
  return {
    modalities: {
      image: detection.modalities.image,
      audio: detection.modalities.audio,
      video: detection.modalities.video,
    },
    source: detection.source,
    canReset: false,
  };
}
function mergeModelLists(...lists: Array<LlmProviderModelInfo[] | undefined>): LlmProviderModelInfo[] {
  const map = new Map<string, LlmProviderModelInfo>();
  for (const list of lists) {
    for (const item of list || []) {
      if (!item || typeof item.id !== "string" || !item.id) continue;
      const prev = map.get(item.id);
      const itemName = item.name && item.name !== item.id ? item.name : undefined;
      const prevName = prev?.name && prev.name !== item.id ? prev.name : undefined;
      const name = itemName || prevName || item.name || prev?.name;
      const reasoning = item.reasoning === true || prev?.reasoning === true ? true : undefined;
      const contextWindow = typeof item.contextWindow === "number" ? item.contextWindow : prev?.contextWindow;
      const maxTokens = typeof item.maxTokens === "number" ? item.maxTokens : prev?.maxTokens;
      // Existing provider metadata comes before discovered lists, so keep the
      // first modality metadata seen instead of overwriting explicit overrides.
      const modalities = prev?.modalities || item.modalities;
      const modalitiesSource = prev?.modalitiesSource || item.modalitiesSource;
      const modalityOverrides = prev?.modalityOverrides || item.modalityOverrides;
      map.set(item.id, {
        id: item.id,
        ...(name ? { name } : {}),
        ...(reasoning ? { reasoning: true } : {}),
        ...(typeof contextWindow === "number" ? { contextWindow } : {}),
        ...(typeof maxTokens === "number" ? { maxTokens } : {}),
        ...(modalities ? { modalities } : {}),
        ...(modalitiesSource ? { modalitiesSource } : {}),
        ...(modalityOverrides ? { modalityOverrides } : {}),
      });
    }
  }
  return Array.from(map.values());
}

function sourceLabel(provider: LlmProviderInfo): string {
  if (provider.source === "stored") return provider.keyMasked ? `key ${provider.keyMasked}` : provider.local ? "local endpoint" : "no API key";
  if (provider.source === "env") return `env ${provider.envConfigured.join(", ")}`;
  if (provider.source === "oauth") return "OAuth";
  if (provider.source === "config") {
    if (provider.envConfigured.length > 0) return `env ${provider.envConfigured.join(", ")}`;
    if (provider.keyMasked) return `key ${provider.keyMasked}`;
    if (provider.local) return "local endpoint";
    return provider.kind === "custom" ? "no API key" : "models.json";
  }
  if (provider.missingEnvVar) return `missing env ${provider.missingEnvVar}`;
  return "not configured";
}

function kindLabel(kind: LlmProviderInfo["kind"]): string {
  if (kind === "gateway") return "gateway";
  if (kind === "local") return "local";
  if (kind === "custom") return "custom";
  return "provider";
}

function ProviderModelModalityChips({ provider }: { provider: LlmProviderInfo }) {
  if (!provider.models.length) return null;
  const preview = provider.models.slice(0, 4);
  return (
    <div className="provider-model-modalities" aria-label={`Model input modalities for ${provider.name}`}>
      {preview.map((model) => {
        const effective = model.modalities || detectModelModalities(model.id, { name: model.name }).modalities;
        const enabled = MODALITY_ROWS.filter(({ key }) => effective[key]);
        const source = model.modalitiesSource || "detected";
        return (
          <span key={model.id} className="provider-model-modality" data-model={model.id} data-modality-source={source}>
            <span className="provider-model-modality-id">{model.id}</span>
            {enabled.length === 0 ? (
              <span className="provider-modality-badge">Text only</span>
            ) : (
              enabled.map(({ key, label }) => (
                <span
                  key={key}
                  className={`provider-modality-badge${source === "detected" ? " is-auto" : ""}`}
                  data-modality={key}
                >
                  {label}
                </span>
              ))
            )}
          </span>
        );
      })}
      {provider.models.length > preview.length && (
        <span className="provider-modality-more">+{provider.models.length - preview.length} more</span>
      )}
    </div>
  );
}

export function ProviderHub() {
  const setModal = useApp((s) => s.setModal);
  const pushModal = useApp((s) => s.pushModal);
  const pushToast = useApp((s) => s.pushToast);
  const reloadAfterProviderChange = useApp((s) => s.reloadAfterProviderChange);
  const setModel = useApp((s) => s.setModel);
  const [catalog, setCatalog] = useState<LlmProviderPresetInfo[]>([]);
  const [list, setList] = useState<LlmProviderListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ preset?: LlmProviderPresetInfo; existing?: LlmProviderInfo } | null>(null);

  const [mode, setMode] = useState<AuthMode>("api_key");
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [envVar, setEnvVar] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiProtocol, setApiProtocol] = useState("openai-completions");
  const [modelsText, setModelsText] = useState("");
  const [discovered, setDiscovered] = useState<LlmProviderModelInfo[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  const [testResult, setTestResult] = useState<LlmProviderTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [refreshedModels, setRefreshedModels] = useState<Record<string, LlmProviderModelInfo[]>>({});
  const [modalityEdits, setModalityEdits] = useState<Record<string, ModalityEdit>>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const [nextCatalog, nextList] = await Promise.all([window.piDesktop.providers.catalog(), window.piDesktop.providers.list()]);
      setCatalog(Array.isArray(nextCatalog) ? nextCatalog : []);
      setList(nextList);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const providers = list?.providers || [];
  const connected = providers.filter((item) => item.configured);
  const available = providers.filter((item) => !item.configured);
  const filteredAvailable = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return available;
    return available.filter((item) => `${item.name} ${item.id} ${item.description} ${item.kind}`.toLowerCase().includes(q));
  }, [available, query]);

  const isCustomOrLocal = Boolean(editing && (!editing.preset || editing.preset.kind === "local" || editing.preset.local));

  const startSetup = (preset?: LlmProviderPresetInfo, existing?: LlmProviderInfo) => {
    setEditing({ preset, existing });
    const providerId = preset?.id || existing?.id || "";
    const existingEnvVar = existing?.envVar || existing?.envConfigured?.find((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
    const nextMode: AuthMode = existing?.envVar || existing?.source === "env" ? "env" : preset?.local ? "local" : preset ? "api_key" : "custom";
    setMode(nextMode);
    setApiKey("");
    setClearApiKey(false);
    setEnvVar(existingEnvVar || existing?.envConfigured?.[0] || preset?.envVars?.[0] || "");
    setBaseUrl(existing?.baseUrl || preset?.baseUrl || "");
    setApiProtocol(existing?.api || preset?.api || "openai-completions");
    const mergedModels = mergeModelLists(existing?.models, providerId ? refreshedModels[providerId] : undefined);
    const existingModelIds = mergedModels.map((item) => item.id);
    const fallbackModel = existing?.id && list?.defaultProvider === existing.id && list?.defaultModel ? [list.defaultModel] : [];
    const modelIds = Array.from(new Set([...fallbackModel, ...existingModelIds]));
    setModelsText(modelIds.join("\n"));
    setDiscovered(mergedModels);
    setDefaultModel(modelIds[0] || "");
    setModalityEdits({});
    setTestResult(null);
    setError(null);
  };

  const modelItems = useMemo(() => {
    const map = new Map<string, LlmProviderModelInfo>();
    for (const item of discovered) map.set(item.id, item);
    for (const line of modelsText.split(/[\n,]+/)) {
      const id = line.trim();
      if (id && !map.has(id)) map.set(id, { id });
    }
    return Array.from(map.values());
  }, [discovered, modelsText]);

  const setModality = (item: LlmProviderModelInfo, key: ModalityKey, checked: boolean) => {
    const current = resolveUiModalities(item, modalityEdits[item.id]);
    setModalityEdits((prev) => ({
      ...prev,
      [item.id]: {
        image: key === "image" ? checked : current.modalities.image,
        audio: key === "audio" ? checked : current.modalities.audio,
        video: key === "video" ? checked : current.modalities.video,
      },
    }));
  };

  const resetModalities = (id: string) => {
    setModalityEdits((prev) => ({ ...prev, [id]: "auto" }));
  };

  const runTest = async () => {
    if (!editing) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const result = await window.piDesktop.providers.test({
        providerId: editing.preset?.id || editing.existing?.id,
        baseUrl,
        api: apiProtocol,
        apiKey,
        clearApiKey: clearApiKey || undefined,
        envVar,
        mode,
      });
      setTestResult(result);
      if (result.models?.length) {
        const providerId = editing.preset?.id || editing.existing?.id || "";
        const merged = mergeModelLists(editing.existing?.models, providerId ? refreshedModels[providerId] : undefined, discovered, result.models);
        setDiscovered(merged);
        if (!defaultModel) setDefaultModel(result.models[0].id);
        if (isCustomOrLocal && !modelsText.trim()) {
          setModelsText(result.models.slice(0, 60).map((item) => item.id).join("\n"));
        }
      }
    } catch (err) {
      setTestResult({ ok: false, latencyMs: 0, models: [], error: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!editing) return;
    const preset = editing.preset;
    const providerId = preset?.id || editing.existing?.id || `custom-${Date.now().toString(36)}`;
    const models = modelsText
      .split(/[\n,]+/)
      .map((line) => line.trim())
      .filter(Boolean);
    const selectedModel = defaultModel.trim() || models[0] || "";
    if (isCustomOrLocal && models.length === 0 && selectedModel) models.push(selectedModel);
    if (isCustomOrLocal && models.length === 0) {
      setError("Enter at least one model ID or run Test connection to discover models.");
      return;
    }
    if (!selectedModel) {
      setError("Choose or enter a default model (run Test connection to discover models).");
      return;
    }
    if (mode === "api_key" && !apiKey.trim() && (clearApiKey || !editing.existing?.stored)) {
      setError("Enter an API key.");
      return;
    }
    const modelMeta = new Map(
      mergeModelLists(editing.existing?.models, refreshedModels[providerId], discovered).map((item) => [item.id, item]),
    );
    setSaving(true);
    setError(null);
    try {
      await window.piDesktop.providers.save({
        providerId,
        name: editing.existing?.name || preset?.name || providerId,
        mode,
        apiKey: apiKey.trim() || undefined,
        clearApiKey: clearApiKey || undefined,
        envVar: envVar.trim() || undefined,
        // Send explicit values for presets too so cleared overrides and
        // preset-default protocol selections reset the stored override.
        baseUrl: baseUrl.trim(),
        api: apiProtocol,
        models: isCustomOrLocal
          ? models.map((id) => {
              const meta = modelMeta.get(id);
              const edit = modalityEdits[id];
              return {
                id,
                ...(meta?.name ? { name: meta.name } : {}),
                ...(meta?.reasoning === true ? { reasoning: true } : {}),
                ...(typeof meta?.contextWindow === "number" ? { contextWindow: meta.contextWindow } : {}),
                ...(typeof meta?.maxTokens === "number" ? { maxTokens: meta.maxTokens } : {}),
                ...(edit === "auto"
                  ? { modalities: null }
                  : edit && typeof edit === "object"
                    ? { modalities: edit as LlmProviderModelModalityOverrides }
                    : {}),
              };
            })
          : undefined,
        defaultModel: selectedModel || undefined,
        setDefault: true,
      });
      const reloaded = await reloadAfterProviderChange();
      if (reloaded && selectedModel) {
        try {
          await setModel(providerId, selectedModel);
        } catch {
          // The model will be selectable from the model picker even if switching failed.
        }
      }
      setApiKey("");
      setClearApiKey(false);
      pushToast(`Provider connected: ${editing.existing?.name || preset?.name || providerId}`, "info");
      setEditing(null);
      setModal(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const refreshModels = async (provider: LlmProviderInfo) => {
    setRefreshingId(provider.id);
    try {
      const result = await window.piDesktop.providers.refreshModels(provider.id);
      if (result.ok) {
        setRefreshedModels((prev) => ({ ...prev, [provider.id]: result.models }));
        pushToast(`${provider.name}: ${result.models.length} model${result.models.length === 1 ? "" : "s"}${result.persisted ? " saved" : ""} · ${result.latencyMs} ms`, "info");
        await refresh();
      } else {
        pushToast(`Refresh failed: ${result.error || "Connection failed"}`, "error");
      }
    } catch (err) {
      pushToast(`Refresh failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setRefreshingId(null);
    }
  };

  const remove = async (provider: LlmProviderInfo) => {
    if (!window.confirm(`Remove ${provider.name} from Pi Nook? Stored credentials for this provider will be deleted.`)) return;
    try {
      await window.piDesktop.providers.remove(provider.id);
      await reloadAfterProviderChange();
      pushToast(`Provider removed: ${provider.name}`, "info");
      await refresh();
    } catch (err) {
      pushToast(`Remove failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  };

  if (editing) {
    const preset = editing.preset;
    const existing = editing.existing;
    const title = existing?.name || preset?.name || "Custom endpoint";
    return (
      <ModalShell title={`Connect ${title}`} subtitle="Takes about 30 seconds · secrets stay in the main process" size="medium" onClose={() => setEditing(null)}>
        <div className="provider-form">
          {preset?.description && <p className="provider-form-desc">{preset.description}</p>}
          {!preset && <p className="provider-form-desc">OpenAI-, Anthropic- or Google-compatible endpoint (Ollama, LM Studio, vLLM, a gateway, or your own server).</p>}

          <div className="provider-field">
            <span className="provider-label">Connection</span>
            <div className="segmented provider-segmented">
              {!preset && (
                <>
                  <button
                    type="button"
                    className={mode === "custom" || mode === "api_key" || mode === "local" ? "is-active" : ""}
                    onClick={() => setMode("custom")}
                  >
                    API key / token
                  </button>
                  <button type="button" className={mode === "env" ? "is-active" : ""} onClick={() => setMode("env")}>
                    Environment variable
                  </button>
                </>
              )}
              {preset && !isCustomOrLocal && (
                <>
                  <button type="button" className={mode === "api_key" ? "is-active" : ""} onClick={() => setMode("api_key")}>API key</button>
                  <button type="button" className={mode === "env" ? "is-active" : ""} onClick={() => setMode("env")}>Environment variable</button>
                </>
              )}
              {preset?.kind === "local" && <button type="button" className={mode === "local" ? "is-active" : ""}>Local server</button>}
            </div>
          </div>

          {mode !== "env" && (mode === "api_key" || isCustomOrLocal) && (
            <div className="provider-field">
              <label className="provider-label" htmlFor="provider-api-key-input">
                {isCustomOrLocal ? "API key / token" : "API key"}
              </label>
              <input
                id="provider-api-key-input"
                className="text-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (clearApiKey) setClearApiKey(false);
                }}
                placeholder={
                  clearApiKey
                    ? "Stored key will be cleared on save"
                    : existing?.keyMasked
                      ? `Stored: ${existing.keyMasked} — leave blank to keep`
                      : isCustomOrLocal
                        ? "Paste your API key or token"
                        : "Paste your API key"
                }
              />
              <span className="provider-help">
                {isCustomOrLocal
                  ? "Stored in the main process auth.json (0600) and never shown again. Leave blank to keep a stored key; optional for local endpoints without authentication."
                  : "Stored in the agent auth file with 0600 permissions; never shown in the renderer after saving."}
              </span>
              {isCustomOrLocal && (clearApiKey || (existing?.keyMasked && !apiKey.trim())) && (
                <div className="provider-test-row">
                  {clearApiKey ? (
                    <>
                      <span className="provider-help">Stored key will be cleared when you save.</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-small"
                        onClick={() => {
                          setClearApiKey(false);
                          setApiKey("");
                        }}
                      >
                        Undo
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="provider-help">Stored key: {existing?.keyMasked}</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-small"
                        onClick={() => {
                          setClearApiKey(true);
                          setApiKey("");
                        }}
                      >
                        Clear stored key
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {mode === "env" && (
            <label className="provider-field">
              <span className="provider-label">Environment variable</span>
              <input
                className="text-input"
                value={envVar}
                onChange={(e) => setEnvVar(e.target.value)}
                placeholder={preset?.envVars?.[0] || "MY_API_KEY"}
                spellCheck={false}
              />
              <span className="provider-help">Pi Nook reads this variable from its process environment; no key is stored in auth.json.</span>
            </label>
          )}

          {isCustomOrLocal && (
            <>
              <label className="provider-field">
                <span className="provider-label">Base URL</span>
                <input
                  className="text-input"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://localhost:11434/v1"
                  spellCheck={false}
                />
              </label>
              <label className="provider-field">
                <span className="provider-label">API protocol</span>
                <HarnessSelect
                  className="text-input"
                  value={apiProtocol}
                  onChange={setApiProtocol}
                  ariaLabel="API protocol"
                  options={[
                    { value: "openai-completions", label: "OpenAI Chat Completions" },
                    { value: "openai-responses", label: "OpenAI Responses" },
                    { value: "anthropic-messages", label: "Anthropic Messages" },
                    { value: "google-generative-ai", label: "Google Generative AI" },
                  ]}
                />
              </label>
              <label className="provider-field">
                <span className="provider-label">Model IDs (one per line)</span>
                <textarea
                  className="text-input provider-models-text"
                  rows={3}
                  value={modelsText}
                  onChange={(e) => setModelsText(e.target.value)}
                  placeholder="qwen2.5-coder:7b"
                  spellCheck={false}
                />
              </label>
              {modelItems.length > 0 && (
                <div className="provider-field provider-modalities" data-testid="provider-modalities">
                  <span className="provider-label">Input modalities</span>
                  <span className="provider-help">
                    Text is always accepted. Images, audio and video are auto-detected from the model id and name; toggle any switch to override explicitly, or press Auto to return to detection.
                  </span>
                  <div className="provider-modalities-list">
                    {modelItems.map((item) => {
                      const resolved = resolveUiModalities(item, modalityEdits[item.id]);
                      const source = resolved.source || "detected";
                      return (
                        <div
                          key={item.id}
                          className="provider-modality-card"
                          data-modality-model={item.id}
                          data-modality-source={source}
                        >
                          <div className="provider-modality-head">
                            <span className="provider-modality-model">{item.id}</span>
                            <span
                              className={`provider-modality-source is-${source}`}
                              data-modality-source={source}
                              title={modalitySourceTitle(source)}
                            >
                              {modalitySourceLabel(source)}
                            </span>
                            {resolved.canReset && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-small provider-modality-reset"
                                onClick={() => resetModalities(item.id)}
                                title="Return this model to automatic modality detection"
                              >
                                Auto
                              </button>
                            )}
                          </div>
                          <div className="provider-modality-controls">
                            {MODALITY_ROWS.map(({ key, label }) => (
                              <div className="provider-modality-control" key={key}>
                                <Toggle
                                  checked={resolved.modalities[key]}
                                  onChange={(checked) => setModality(item, key, checked)}
                                  aria-label={`${label} input for ${item.id}`}
                                  data-modality={key}
                                  data-modality-model={item.id}
                                />
                                <span className="provider-modality-control-label">{label}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {!isCustomOrLocal && (
            <label className="provider-field">
              <span className="provider-label">Base URL override (optional)</span>
              <input
                className="text-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={preset?.baseUrl || "Leave empty for the default endpoint"}
                spellCheck={false}
              />
            </label>
          )}

          <div className="provider-test-row">
            <button className="btn btn-ghost btn-small" onClick={() => void runTest()} disabled={testing}>
              <IconRefresh size={14} /> {testing ? "Testing…" : "Test connection"}
            </button>
            {testResult && (
              <span className={`provider-test-result ${testResult.ok ? "is-ok" : "is-error"}`}>
                {testResult.ok ? (
                  <>
                    <IconCircleCheck size={14} /> Connected in {testResult.latencyMs} ms · {testResult.models.length} models
                  </>
                ) : (
                  <>
                    <IconAlertTriangle size={14} /> {testResult.error || "Connection failed"}
                  </>
                )}
              </span>
            )}
          </div>
          {testResult && !testResult.ok && testResult.hint && <div className="provider-help">{testResult.hint}</div>}

          {(modelItems.length > 0 || !isCustomOrLocal) && (
            <label className="provider-field">
              <span className="provider-label">Default model</span>
              {modelItems.length > 0 ? (
                <HarnessSelect
                  className="text-input"
                  value={defaultModel}
                  onChange={setDefaultModel}
                  ariaLabel="Default model"
                  options={[
                    { value: "", label: "Choose a model…" },
                    ...modelItems.map((item) => ({
                      value: item.id,
                      label: item.name && item.name !== item.id ? `${item.id} — ${item.name}` : item.id,
                    })),
                  ]}
                />
              ) : (
                <input
                  className="text-input"
                  value={defaultModel}
                  onChange={(e) => setDefaultModel(e.target.value)}
                  placeholder={preset?.id === "openai" ? "gpt-5.2" : "Model ID"}
                  spellCheck={false}
                />
              )}
              <span className="provider-help">Pi Nook will remember this as the default for new chats and apply it to the current idle chat.</span>
            </label>
          )}

          {error && <div className="provider-error" role="alert"><IconAlertTriangle size={14} /> {error}</div>}

          <div className="provider-form-actions">
            <button className="btn btn-ghost btn-small" onClick={() => setEditing(null)}>
              <IconArrowLeft size={14} /> Back
            </button>
            <button className="btn btn-accent btn-small" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save & use"}
            </button>
          </div>
        </div>
      </ModalShell>
    );
  }

  return (
    <ModalShell title="Providers & Models" subtitle={list?.defaultProvider ? `Default: ${list.defaultProvider}${list.defaultModel ? `/${list.defaultModel}` : ""}` : "Connect an LLM provider"} size="large" onClose={() => setModal(null)}>
      <div className="provider-hub">
        <div className="provider-toolbar">
          <div className="modal-search">
            <IconSearch size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search providers…" spellCheck={false} />
          </div>
          <button className="btn btn-ghost btn-small" onClick={() => void refresh()} disabled={loading}>
            <IconRefresh size={14} /> Refresh
          </button>
        </div>

        {error && <div className="provider-error" role="alert"><IconAlertTriangle size={14} /> {error}</div>}
        {loading && !list ? (
          <div className="modal-empty">Loading providers…</div>
        ) : (
          <div className="modal-scroll provider-list">
            <section className="provider-section">
              <div className="provider-section-title">Connected ({connected.length})</div>
              {connected.length === 0 && (
                <div className="provider-empty">
                  <IconServer size={18} />
                  <div>
                    <div className="provider-empty-title">No provider configured yet</div>
                    <div className="provider-empty-desc">Pick a provider below, paste an API key or connect a local server. It takes a few seconds.</div>
                  </div>
                </div>
              )}
              {connected.map((provider) => (
                <div key={provider.id} className="provider-row">
                  <div className="provider-row-main">
                    <div className="provider-row-name">
                      {provider.name}
                      <span className={`badge ${provider.kind === "local" ? "badge-success" : "badge-accent"}`}>{kindLabel(provider.kind)}</span>
                      {list?.defaultProvider === provider.id && <span className="badge">default</span>}
                    </div>
                    <div className="provider-row-desc">{provider.description}</div>
                    <div className="provider-row-meta">{sourceLabel(provider)} · {provider.baseUrl || "built-in endpoint"}{provider.models.length > 0 ? ` · ${provider.models.length} model${provider.models.length === 1 ? "" : "s"}` : ""}</div>
                    <ProviderModelModalityChips provider={provider} />
                  </div>
                  <div className="provider-row-actions">
                    <button className="btn btn-ghost btn-small" onClick={() => void refreshModels(provider)} disabled={refreshingId === provider.id} title="Rediscover models from this provider">
                      <IconRefresh size={14} /> {refreshingId === provider.id ? "Refreshing…" : "Models"}
                    </button>
                    <button className="btn btn-ghost btn-small" onClick={() => startSetup(catalog.find((item) => item.id === provider.id), provider)}>Edit</button>
                    <button className="btn btn-ghost btn-small provider-danger" onClick={() => void remove(provider)}>Remove</button>
                  </div>
                </div>
              ))}
            </section>

            <section className="provider-section">
              <div className="provider-section-title">Available providers</div>
              <button className="provider-add-custom" onClick={() => startSetup(undefined)}>
                <IconPlus size={15} />
                <span>
                  <strong>Custom endpoint</strong>
                  <small>OpenAI / Anthropic / Google-compatible URL, Ollama, LM Studio, vLLM, gateway</small>
                </span>
              </button>
              {filteredAvailable.length === 0 && <div className="provider-empty-desc">No other providers match.</div>}
              {filteredAvailable.map((provider) => (
                <div key={provider.id} className="provider-row is-available">
                  <div className="provider-row-main">
                    <div className="provider-row-name">
                      {provider.name}
                      <span className="badge">{kindLabel(provider.kind)}</span>
                      {provider.envConfigured.length > 0 && <span className="badge badge-success">env detected</span>}
                    </div>
                    <div className="provider-row-desc">{provider.description}</div>
                    {provider.envVars.length > 0 && <div className="provider-row-meta">Env: {provider.envVars.join(", ")}</div>}
                  </div>
                  <div className="provider-row-actions">
                    <button className="btn btn-ghost btn-small" onClick={() => startSetup(catalog.find((item) => item.id === provider.id), provider)}>
                      <IconPlus size={14} /> Connect
                    </button>
                  </div>
                </div>
              ))}
            </section>
          </div>
        )}
        <div className="provider-footer">
          <button className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "doctor" })}>
            <IconSettings size={14} /> Run Doctor
          </button>
          <span className="provider-footer-note">Keys are stored only in the main process · auth.json 0600</span>
        </div>
      </div>
    </ModalShell>
  );
}

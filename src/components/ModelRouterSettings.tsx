import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconActivity,
  IconAlertTriangle,
  IconBolt,
  IconCoin,
  IconCpu,
  IconEdit,
  IconGauge,
  IconLock,
  IconPlus,
  IconRefresh,
  IconRoute,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { HarnessSelect, type HarnessSelectOption } from "./HarnessSelect";
import { useDialogFocus } from "./dialog-focus";
import { useI18n } from "../lib/i18n";
import {
  ROUTER_MAX_FALLBACKS,
  ROUTER_MAX_KEYWORDS,
  ROUTER_MAX_RULES,
  ROUTER_PRIORITY_MAX,
  ROUTER_PRIORITY_MIN,
  ROUTER_THINKING_LEVELS,
  RouterError,
  defaultRouterConfig,
  formatRouterPercent,
  formatRouterTokens,
  formatRouterUsd,
  getModelPricing,
  normalizeRouterConfig,
  type RouterConfig,
  type RouterGuardAction,
  type RouterGuardConfig,
  type RouterModelPricing,
  type RouterRouteResult,
  type RouterRule,
  type RouterTargetSpec,
  type RouterTask,
  type RouterUsageBucket,
} from "../lib/model-router";
import { useApp } from "../state/store";
import type { LlmProviderInfo } from "../types";

interface CatalogModel {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  providerName?: string;
  pricing?: RouterModelPricing;
  cost?: Record<string, number>;
}

interface RuleDraft {
  id?: string;
  name: string;
  enabled: boolean;
  priority: string;
  task: string;
  keywords: string;
  minContext: string;
  maxContext: string;
  provider: string;
  modelId: string;
  thinking: string;
  fallback: string[];
  error: string;
}

interface GuardDraft {
  daily: string;
  monthly: string;
  session: string;
  warnAt: string;
  action: RouterGuardAction;
  downgrade: string;
}

type ConfirmState = { kind: "delete-rule"; rule: RouterRule } | { kind: "reset-usage" } | null;

const TASK_OPTIONS: Array<{ value: string; key: string }> = [
  { value: "", key: "router.taskAny" },
  { value: "quick", key: "router.taskQuick" },
  { value: "coding", key: "router.taskCoding" },
  { value: "research", key: "router.taskResearch" },
  { value: "vision", key: "router.taskVision" },
  { value: "long_context", key: "router.taskLongContext" },
  { value: "general", key: "router.taskGeneral" },
];

const THINKING_OPTIONS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const EMPTY_BUCKET: RouterUsageBucket = {
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  costUsd: 0,
};

function modelKey(provider: string, modelId: string): string {
  return `${provider}/${modelId}`;
}

function parseModelKey(value: string): { provider?: string; modelId?: string } {
  const raw = String(value || "").trim();
  if (!raw) return {};
  const index = raw.indexOf("/");
  if (index < 0) return { modelId: raw };
  const provider = raw.slice(0, index).trim();
  const modelId = raw.slice(index + 1).trim();
  return {
    ...(provider ? { provider } : {}),
    ...(modelId ? { modelId } : {}),
  };
}

function fallbackToKey(entry: { provider?: string; modelId?: string }): string {
  if (entry.provider && entry.modelId) return `${entry.provider}/${entry.modelId}`;
  if (entry.provider) return `${entry.provider}/`;
  return `/${entry.modelId || ""}`;
}

function parseKeywords(value: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const piece of String(value || "").split(/[,\n]+/)) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

function parseOptionalUsd(value: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = String(value || "").trim();
  if (!trimmed) return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000) return { ok: false };
  return { ok: true, value: parsed };
}

function parseOptionalInteger(value: string): { ok: true; value: number | undefined } | { ok: false } {
  const trimmed = String(value || "").trim();
  if (!trimmed) return { ok: true, value: undefined };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0 || parsed > 100_000_000) return { ok: false };
  return { ok: true, value: parsed };
}

function draftFromRule(rule: RouterRule): RuleDraft {
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    priority: String(rule.priority ?? 0),
    task: rule.match?.task || "",
    keywords: (rule.match?.keywords || []).join(", "),
    minContext: rule.match?.minContextTokens !== undefined ? String(rule.match.minContextTokens) : "",
    maxContext: rule.match?.maxContextTokens !== undefined ? String(rule.match.maxContextTokens) : "",
    provider: rule.target?.provider || "",
    modelId: rule.target?.modelId || "",
    thinking: rule.target?.thinking || "",
    fallback: (rule.fallback || []).map((entry) => fallbackToKey(entry)),
    error: "",
  };
}

function emptyRuleDraft(): RuleDraft {
  return {
    name: "",
    enabled: true,
    priority: "0",
    task: "",
    keywords: "",
    minContext: "",
    maxContext: "",
    provider: "",
    modelId: "",
    thinking: "",
    fallback: [],
    error: "",
  };
}

function draftFromGuard(guard: RouterGuardConfig): GuardDraft {
  return {
    daily: guard.dailyLimitUsd !== null && guard.dailyLimitUsd !== undefined ? String(guard.dailyLimitUsd) : "",
    monthly: guard.monthlyLimitUsd !== null && guard.monthlyLimitUsd !== undefined ? String(guard.monthlyLimitUsd) : "",
    session: guard.perSessionLimitUsd !== null && guard.perSessionLimitUsd !== undefined ? String(guard.perSessionLimitUsd) : "",
    warnAt: String(guard.warnAtPercent ?? 80),
    action: guard.action || "warn",
    downgrade: guard.downgrade?.provider && guard.downgrade?.modelId ? modelKey(guard.downgrade.provider, guard.downgrade.modelId) : "",
  };
}

function generateRuleId(): string {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function guardStatusLabelKey(status: string): string {
  switch (status) {
    case "warning":
      return "router.stateWarning";
    case "limit":
      return "router.stateLimit";
    case "downgrade":
    case "downgrade_unavailable":
      return "router.stateDowngrade";
    case "ok":
      return "router.stateOk";
    default:
      return "router.stateDisabled";
  }
}

export function ModelRouterSettings() {
  const { t } = useI18n();
  const routerConfig = useApp((s) => s.routerConfig);
  const routerUsageSummary = useApp((s) => s.routerUsageSummary);
  const routerLoading = useApp((s) => s.routerLoading);
  const routerSaving = useApp((s) => s.routerSaving);
  const routerError = useApp((s) => s.routerError);
  const availableModels = useApp((s) => s.availableModels);
  const activeModel = useApp((s) => s.model);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const loadRouterConfig = useApp((s) => s.loadRouterConfig);
  const saveRouterConfig = useApp((s) => s.saveRouterConfig);
  const loadRouterUsage = useApp((s) => s.loadRouterUsage);
  const previewRouter = useApp((s) => s.previewRouter);
  const resetRouterUsage = useApp((s) => s.resetRouterUsage);
  const pushToast = useApp((s) => s.pushToast);

  const config = routerConfig || defaultRouterConfig();
  const [providers, setProviders] = useState<LlmProviderInfo[]>([]);
  const [ruleDraft, setRuleDraft] = useState<RuleDraft | null>(null);
  const [guardDraft, setGuardDraft] = useState<GuardDraft>(() => draftFromGuard(config.guard));
  const [guardError, setGuardError] = useState("");
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [previewPrompt, setPreviewPrompt] = useState("");
  const [previewResult, setPreviewResult] = useState<RouterRouteResult | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewRunning, setPreviewRunning] = useState(false);
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  useDialogFocus({
    active: Boolean(confirm),
    containerRef: confirmDialogRef,
    onEscape: () => setConfirm(null),
    initialFocusRef: confirmCancelRef,
  });

  useEffect(() => {
    void loadRouterConfig();
    void loadRouterUsage(activeSessionId || undefined);
    let cancelled = false;
    Promise.resolve()
      .then(() => window.piDesktop?.providers?.list?.())
      .then((result) => {
        if (cancelled) return;
        setProviders(Array.isArray(result?.providers) ? result.providers : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setGuardDraft(draftFromGuard(config.guard));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routerConfig]);

  const catalog = useMemo<CatalogModel[]>(() => {
    const map = new Map<string, CatalogModel>();
    for (const provider of providers) {
      for (const model of provider.models || []) {
        if (!provider?.id || !model?.id) continue;
        map.set(modelKey(provider.id, model.id), {
          provider: provider.id,
          id: model.id,
          name: model.name,
          reasoning: model.reasoning,
          contextWindow: model.contextWindow,
          providerName: provider.name,
        });
      }
    }
    for (const model of availableModels || []) {
      if (!model?.provider || !model?.id) continue;
      const key = modelKey(model.provider, model.id);
      const existing = map.get(key);
      map.set(key, {
        provider: model.provider,
        id: model.id,
        name: model.name || existing?.name,
        reasoning: typeof model.reasoning === "boolean" ? model.reasoning : existing?.reasoning,
        contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : existing?.contextWindow,
        providerName: existing?.providerName || model.provider,
        pricing: model.pricing || existing?.pricing,
        cost: model.cost || existing?.cost,
      });
    }
    return Array.from(map.values()).sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
  }, [providers, availableModels]);

  const providerName = useCallback(
    (id: string) => providers.find((provider) => provider.id === id)?.name || id,
    [providers],
  );

  const providerOptions = useMemo<HarnessSelectOption[]>(() => {
    const ids = new Set<string>();
    for (const provider of providers) if (provider?.id) ids.add(provider.id);
    for (const model of catalog) ids.add(model.provider);
    for (const rule of config.rules) {
      if (rule.target?.provider) ids.add(rule.target.provider);
      for (const fallback of rule.fallback || []) if (fallback.provider) ids.add(fallback.provider);
    }
    if (ruleDraft?.provider) ids.add(ruleDraft.provider);
    return [
      { value: "", label: t("router.anyProvider") },
      ...Array.from(ids)
        .sort()
        .map((id) => ({ value: id, label: `${providerName(id)} (${id})` })),
    ];
  }, [providers, catalog, config.rules, ruleDraft?.provider, providerName, t]);

  const modelOptionsFor = useCallback(
    (provider: string, extraModelId?: string): HarnessSelectOption[] => {
      const ids = new Set<string>();
      for (const model of catalog) {
        if (provider && model.provider !== provider) continue;
        ids.add(model.id);
      }
      if (extraModelId) ids.add(extraModelId);
      return [
        { value: "", label: t("router.anyModel") },
        ...Array.from(ids)
          .sort()
          .map((id) => {
            const entry = catalog.find((model) => model.id === id && (!provider || model.provider === provider));
            return { value: id, label: entry?.name ? `${id} — ${entry.name}` : id };
          }),
      ];
    },
    [catalog, t],
  );

  const fallbackOptions = useMemo<HarnessSelectOption[]>(() => {
    const values = new Set<string>();
    for (const model of catalog) values.add(modelKey(model.provider, model.id));
    for (const key of ruleDraft?.fallback || []) if (key) values.add(key);
    return [
      { value: "", label: t("router.fallbackNone") },
      ...Array.from(values)
        .sort()
        .map((key) => ({ value: key, label: key })),
    ];
  }, [catalog, ruleDraft?.fallback, t]);

  const downgradeOptions = useMemo<HarnessSelectOption[]>(() => {
    const values = new Set<string>();
    for (const model of catalog) values.add(modelKey(model.provider, model.id));
    if (guardDraft.downgrade) values.add(guardDraft.downgrade);
    if (config.guard.downgrade?.provider && config.guard.downgrade?.modelId) {
      values.add(modelKey(config.guard.downgrade.provider, config.guard.downgrade.modelId));
    }
    return [
      { value: "", label: t("router.guardDowngradeNone") },
      ...Array.from(values)
        .sort()
        .map((key) => ({ value: key, label: key })),
    ];
  }, [catalog, guardDraft.downgrade, config.guard.downgrade, t]);

  const taskOptions = useMemo<HarnessSelectOption[]>(
    () => TASK_OPTIONS.map((option) => ({ value: option.value, label: t(option.key) })),
    [t],
  );

  const thinkingOptions = useMemo<HarnessSelectOption[]>(
    () => [
      { value: "", label: t("router.thinkingKeep") },
      ...THINKING_OPTIONS.map((level) => ({ value: level, label: level })),
    ],
    [t],
  );

  const actionOptions = useMemo<HarnessSelectOption[]>(
    () => [
      { value: "warn", label: t("router.actionWarn") },
      { value: "block", label: t("router.actionBlock") },
      { value: "downgrade", label: t("router.actionDowngrade") },
    ],
    [t],
  );

  const taskLabel = useCallback((task: RouterTask | string) => t(`router.task${task.charAt(0).toUpperCase()}${task.slice(1).replace(/_([a-z])/g, (_m, c) => c.toUpperCase())}`), [t]);

  const errorText = useCallback(
    (error: unknown, fallbackKey = "router.saveFailed") => {
      if (error instanceof RouterError) {
        if (error.code === "ESECRET") return t("router.errSecret");
        return t("router.errInvalid", { error: error.message });
      }
      if (error instanceof Error && error.message) return t("router.errInvalid", { error: error.message });
      return t(fallbackKey);
    },
    [t],
  );

  const toggleRouter = async () => {
    const next: RouterConfig = { ...config, enabled: !config.enabled };
    const saved = await saveRouterConfig(next);
    if (saved) {
      setPreviewResult(null);
      pushToast(t(saved.enabled ? "router.enabledToast" : "router.disabledToast"), "info");
    } else {
      pushToast(t("router.saveFailedToast", { error: routerError || t("router.saveFailed") }), "error");
    }
  };

  const toggleGuard = async () => {
    const next: RouterConfig = { ...config, guard: { ...config.guard, enabled: !config.guard.enabled } };
    const saved = await saveRouterConfig(next);
    if (saved) {
      setPreviewResult(null);
      pushToast(t(saved.guard.enabled ? "router.guardEnabledToast" : "router.guardDisabledToast"), "info");
    } else {
      pushToast(t("router.saveFailedToast", { error: routerError || t("router.saveFailed") }), "error");
    }
  };

  const toggleRule = async (rule: RouterRule) => {
    const next: RouterConfig = {
      ...config,
      rules: config.rules.map((item) => (item.id === rule.id ? { ...item, enabled: !item.enabled } : item)),
    };
    const saved = await saveRouterConfig(next);
    if (saved) {
      setPreviewResult(null);
      pushToast(t(rule.enabled ? "router.ruleDisabledToast" : "router.ruleEnabledToast", { name: rule.name }), "info");
    } else {
      pushToast(t("router.saveFailedToast", { error: routerError || t("router.saveFailed") }), "error");
    }
  };

  const openCreateRule = () => {
    if (config.rules.length >= ROUTER_MAX_RULES) return;
    setRuleDraft(emptyRuleDraft());
  };

  const saveRuleDraft = async () => {
    if (!ruleDraft) return;
    const name = ruleDraft.name.trim();
    if (!name || name.length > 80) {
      setRuleDraft({ ...ruleDraft, error: t("router.errName") });
      return;
    }
    const priorityRaw = ruleDraft.priority.trim();
    const priority = priorityRaw === "" ? 0 : Number(priorityRaw);
    if (!Number.isInteger(priority) || priority < ROUTER_PRIORITY_MIN || priority > ROUTER_PRIORITY_MAX) {
      setRuleDraft({ ...ruleDraft, error: t("router.errPriority") });
      return;
    }
    const keywords = parseKeywords(ruleDraft.keywords);
    if (keywords.length > ROUTER_MAX_KEYWORDS || keywords.some((keyword) => keyword.length > 64)) {
      setRuleDraft({ ...ruleDraft, error: t("router.errKeywords") });
      return;
    }
    const minContext = parseOptionalInteger(ruleDraft.minContext);
    const maxContext = parseOptionalInteger(ruleDraft.maxContext);
    if (!minContext.ok || !maxContext.ok || (minContext.value !== undefined && maxContext.value !== undefined && minContext.value > maxContext.value)) {
      setRuleDraft({ ...ruleDraft, error: t("router.errContext") });
      return;
    }
    const fallback = ruleDraft.fallback
      .map((key) => parseModelKey(key))
      .filter((entry) => entry.provider || entry.modelId);
    if (fallback.length > ROUTER_MAX_FALLBACKS) {
      setRuleDraft({ ...ruleDraft, error: t("router.errFallback") });
      return;
    }
    const hasTarget = Boolean(ruleDraft.provider || ruleDraft.modelId || ruleDraft.thinking);
    if (!hasTarget) {
      setRuleDraft({ ...ruleDraft, error: t("router.errTarget") });
      return;
    }
    if (ruleDraft.thinking && !(ROUTER_THINKING_LEVELS as readonly string[]).includes(ruleDraft.thinking)) {
      setRuleDraft({ ...ruleDraft, error: t("router.errThinking") });
      return;
    }
    const target: RouterTargetSpec = {
      ...(ruleDraft.provider ? { provider: ruleDraft.provider } : {}),
      ...(ruleDraft.modelId ? { modelId: ruleDraft.modelId } : {}),
      ...(ruleDraft.thinking ? { thinking: ruleDraft.thinking as NonNullable<RouterTargetSpec["thinking"]> } : {}),
    };
    const match: RouterRule["match"] = {};
    if (ruleDraft.task) match.task = ruleDraft.task as RouterTask;
    if (keywords.length > 0) match.keywords = keywords;
    if (minContext.value !== undefined) match.minContextTokens = minContext.value;
    if (maxContext.value !== undefined) match.maxContextTokens = maxContext.value;

    const ruleId = ruleDraft.id || generateRuleId();
    // Validate the complete candidate config before persisting (schema + secret checks).
    const candidateRaw = {
      ...config,
      rules: [
        ...config.rules.filter((item) => item.id !== ruleDraft.id),
        {
          id: ruleId,
          name,
          enabled: ruleDraft.enabled,
          priority,
          match,
          target,
          ...(fallback.length > 0 ? { fallback } : {}),
        },
      ],
    };
    let candidate: RouterConfig;
    try {
      candidate = normalizeRouterConfig(candidateRaw);
    } catch (error) {
      setRuleDraft({ ...ruleDraft, error: errorText(error) });
      return;
    }
    const saved = await saveRouterConfig(candidate);
    if (!saved) {
      setRuleDraft({ ...ruleDraft, error: t("router.errSave", { error: routerError || t("router.saveFailed") }) });
      return;
    }
    const wasEditing = Boolean(ruleDraft.id);
    setRuleDraft(null);
    setPreviewResult(null);
    pushToast(t(wasEditing ? "router.ruleUpdatedToast" : "router.ruleCreatedToast", { name }), "info");
  };

  const deleteRule = async (rule: RouterRule) => {
    const candidate = { ...config, rules: config.rules.filter((item) => item.id !== rule.id) };
    const saved = await saveRouterConfig(candidate);
    if (saved) {
      setPreviewResult(null);
      if (ruleDraft?.id === rule.id) setRuleDraft(null);
      pushToast(t("router.ruleDeletedToast", { name: rule.name }), "info");
    } else {
      pushToast(t("router.saveFailedToast", { error: routerError || t("router.saveFailed") }), "error");
    }
    setConfirm(null);
  };

  const saveGuard = async () => {
    setGuardError("");
    const daily = parseOptionalUsd(guardDraft.daily);
    const monthly = parseOptionalUsd(guardDraft.monthly);
    const session = parseOptionalUsd(guardDraft.session);
    if (!daily.ok || !monthly.ok || !session.ok) {
      setGuardError(t("router.guardErrLimit"));
      return;
    }
    const warnRaw = guardDraft.warnAt.trim();
    const warnAt = Number(warnRaw === "" ? "80" : warnRaw);
    if (!Number.isFinite(warnAt) || !Number.isInteger(warnAt) || warnAt < 1 || warnAt > 100) {
      setGuardError(t("router.guardErrWarn"));
      return;
    }
    const action = guardDraft.action;
    if (action !== "warn" && action !== "block" && action !== "downgrade") {
      setGuardError(t("router.guardErrAction"));
      return;
    }
    let downgrade: { provider?: string; modelId?: string } | null = null;
    if (guardDraft.downgrade) {
      const parsed = parseModelKey(guardDraft.downgrade);
      if (!parsed.provider || !parsed.modelId) {
        setGuardError(t("router.guardErrDowngrade"));
        return;
      }
      downgrade = { provider: parsed.provider, modelId: parsed.modelId };
    }
    if (action === "downgrade" && !downgrade) {
      setGuardError(t("router.guardErrDowngrade"));
      return;
    }
    const nextGuard: RouterGuardConfig = {
      enabled: config.guard.enabled,
      dailyLimitUsd: daily.value,
      monthlyLimitUsd: monthly.value,
      perSessionLimitUsd: session.value,
      warnAtPercent: warnAt,
      action,
      downgrade: action === "downgrade" ? downgrade : null,
    };
    let candidate: RouterConfig;
    try {
      candidate = normalizeRouterConfig({ ...config, guard: nextGuard });
    } catch (error) {
      setGuardError(errorText(error));
      return;
    }
    const saved = await saveRouterConfig(candidate);
    if (!saved) {
      setGuardError(t("router.guardSaveFailed", { error: routerError || t("router.saveFailed") }));
      return;
    }
    setPreviewResult(null);
    pushToast(t("router.guardSavedToast"), "info");
  };

  const runPreview = async () => {
    setPreviewError("");
    if (!previewPrompt.trim()) {
      setPreviewError(t("router.previewEmpty"));
      return;
    }
    setPreviewRunning(true);
    try {
      const result = await previewRouter({ prompt: previewPrompt });
      if (result) {
        setPreviewResult(result);
      } else {
        setPreviewResult(null);
        setPreviewError(useApp.getState().routerError || t("router.previewFailed"));
      }
    } finally {
      setPreviewRunning(false);
    }
  };

  const acceptConfirm = async () => {
    if (!confirm) return;
    if (confirm.kind === "reset-usage") {
      const ok = await resetRouterUsage();
      setConfirm(null);
      if (ok) pushToast(t("router.usageResetToast"), "info");
      else pushToast(t("router.usageResetFailed", { error: useApp.getState().routerError || t("router.saveFailed") }), "error");
      return;
    }
    if (confirm.kind === "delete-rule") {
      await deleteRule(confirm.rule);
    }
  };

  const refreshUsage = async () => {
    await Promise.all([loadRouterConfig(), loadRouterUsage(activeSessionId || undefined)]);
  };

  const summary = routerUsageSummary;
  const guardEval = summary?.guard;
  const guardStatus = guardEval?.status || "disabled";
  const bothDisabled = !config.enabled && !config.guard.enabled;
  const pillState = bothDisabled
    ? "disabled"
    : guardStatus === "limit"
      ? "limit"
      : guardStatus === "downgrade" || guardStatus === "downgrade_unavailable"
        ? "downgrade"
        : guardStatus === "warning"
          ? "warning"
          : "ok";
  const pillLabel = t(guardStatusLabelKey(bothDisabled ? "disabled" : guardStatus));
  const today = summary?.today || EMPTY_BUCKET;
  const month = summary?.month || EMPTY_BUCKET;
  const session = summary?.session || EMPTY_BUCKET;
  const periodCards = [
    {
      key: "daily",
      label: t("router.periodDaily"),
      bucket: today,
      limit: config.guard.dailyLimitUsd,
    },
    {
      key: "monthly",
      label: t("router.periodMonthly"),
      bucket: month,
      limit: config.guard.monthlyLimitUsd,
    },
    {
      key: "session",
      label: t("router.periodSession"),
      bucket: session,
      limit: config.guard.perSessionLimitUsd,
    },
  ];
  const modelRows = Object.entries(summary?.byModel || {}).sort((a, b) => {
    const costDiff = (b[1]?.costUsd || 0) - (a[1]?.costUsd || 0);
    if (costDiff !== 0) return costDiff;
    return (b[1]?.totalTokens || 0) - (a[1]?.totalTokens || 0) || a[0].localeCompare(b[0]);
  });

  const previewTargetModel = ruleDraft
    ? catalog.find((model) => model.provider === ruleDraft.provider && model.id === ruleDraft.modelId)
    : undefined;
  const previewPricing = ruleDraft && (ruleDraft.provider || ruleDraft.modelId)
    ? getModelPricing(config, {
        provider: ruleDraft.provider || activeModel?.provider || "",
        modelId: ruleDraft.modelId || activeModel?.id || "",
        pricing: previewTargetModel?.pricing,
        cost: previewTargetModel?.cost,
      })
    : null;
  const previewPricingKnown = Boolean(
    previewPricing && (previewPricing.inputPerMillion !== undefined || previewPricing.outputPerMillion !== undefined),
  );
  const previewPricingText = previewPricingKnown
    ? t("router.pricingRates", {
        input: formatRouterUsd(previewPricing?.inputPerMillion ?? 0, 2),
        output: formatRouterUsd(previewPricing?.outputPerMillion ?? 0, 2),
      })
    : t("router.pricingUnknown");

  if (routerLoading && !routerConfig) {
    return (
      <div className="model-router-settings" aria-label={t("router.title")}>
        <div className="router-loading">{t("router.loading")}</div>
      </div>
    );
  }

  return (
    <section className="model-router-settings" aria-label={t("router.title")} data-router-enabled={config.enabled} data-guard-enabled={config.guard.enabled}>
      <header className="router-hero">
        <div className="router-hero-copy">
          <div className="router-hero-title-row">
            <span className="router-hero-icon" aria-hidden="true">
              <IconRoute size={20} />
            </span>
            <div>
              <h3 className="router-hero-title">{t("router.title")}</h3>
              <p className="router-hero-subtitle">{t("router.subtitle")}</p>
            </div>
          </div>
          <p className="router-hero-explainer">{t("router.explainer")}</p>
        </div>
        <div className="router-hero-controls">
          <div className="router-hero-status-row">
            <span className={`router-state-pill is-${pillState}`} data-router-state={pillState}>
              {pillLabel}
            </span>
            <span className="router-hero-state-note">{t("router.stateNote")}</span>
          </div>
          <div className="router-toggle-row">
            <button
              type="button"
              role="switch"
              aria-checked={config.enabled}
              className={`router-toggle ${config.enabled ? "is-on" : ""}`}
              data-router-toggle="router"
              onClick={() => void toggleRouter()}
              disabled={routerSaving}
            >
              <span className="router-toggle-track" aria-hidden="true">
                <span className="router-toggle-thumb" />
              </span>
              <span className="router-toggle-label">{t("router.routerEnabled")}</span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={config.guard.enabled}
              className={`router-toggle ${config.guard.enabled ? "is-on" : ""}`}
              data-router-toggle="guard"
              onClick={() => void toggleGuard()}
              disabled={routerSaving}
            >
              <span className="router-toggle-track" aria-hidden="true">
                <span className="router-toggle-thumb" />
              </span>
              <span className="router-toggle-label">{t("router.guardEnabled")}</span>
            </button>
          </div>
          <div className="router-hero-flags">
            <span className="router-flag">{config.enabled ? t("router.flagRouterOn") : t("router.flagRouterOff")}</span>
            <span className="router-flag">{config.guard.enabled ? t("router.flagGuardOn") : t("router.flagGuardOff")}</span>
          </div>
        </div>
      </header>

      {routerError ? (
        <div className="router-inline-error" role="alert">
          <IconAlertTriangle size={14} aria-hidden="true" />
          <span>{t("router.saveFailed", { error: routerError })}</span>
        </div>
      ) : null}

      <section className="router-section router-usage-section" aria-label={t("router.usageTitle")}>
        <div className="router-section-head">
          <div>
            <h4 className="router-section-title">
              <IconActivity size={16} aria-hidden="true" /> {t("router.usageTitle")}
            </h4>
            <p className="router-section-desc">{t("router.usageSubtitle")}</p>
          </div>
          <div className="router-section-actions">
            <button type="button" className="btn btn-ghost btn-small router-usage-refresh" onClick={() => void refreshUsage()}>
              <IconRefresh size={14} aria-hidden="true" /> {t("router.refresh")}
            </button>
            <button type="button" className="btn btn-ghost btn-small router-usage-reset" onClick={() => setConfirm({ kind: "reset-usage" })}>
              <IconTrash size={14} aria-hidden="true" /> {t("router.resetUsage")}
            </button>
          </div>
        </div>

        <div className="router-usage-periods">
          {periodCards.map((card) => {
            const spent = Number(card.bucket.costUsd) || 0;
            const limit = card.limit;
            const percent = limit === null || limit === undefined ? null : limit <= 0 ? 100 : Math.min(100, (spent / limit) * 100);
            const rawPercent = limit === null || limit === undefined ? null : limit <= 0 ? 100 : (spent / limit) * 100;
            const barTone = rawPercent !== null && rawPercent >= 100 ? "limit" : rawPercent !== null && rawPercent >= config.guard.warnAtPercent ? "warning" : "ok";
            const ariaValue = percent === null ? 0 : Math.round(Math.min(100, Math.max(0, percent)));
            return (
              <div
                key={card.key}
                className="router-usage-card"
                data-period={card.key}
                data-spent={spent}
                data-limit={limit === null || limit === undefined ? "" : limit}
              >
                <div className="router-usage-card-head">
                  <span className="router-usage-period">{card.label}</span>
                  <span className="router-usage-cost">{formatRouterUsd(spent, 4)}</span>
                </div>
                <div className="router-usage-meta">
                  {t("router.usageMeta", {
                    tokens: formatRouterTokens(card.bucket.totalTokens),
                    requests: card.bucket.requests,
                  })}
                </div>
                <div
                  className={`router-usage-bar ${limit === null || limit === undefined ? "is-unlimited" : ""}`}
                  role="progressbar"
                  aria-label={t("router.usageBarLabel", { period: card.label })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={ariaValue}
                  aria-valuetext={
                    limit === null || limit === undefined
                      ? t("router.usageUnlimited")
                      : t("router.usageLimitLabel", {
                          spent: formatRouterUsd(spent, 4),
                          limit: formatRouterUsd(limit, 2),
                        })
                  }
                >
                  <span
                    className={`router-usage-bar-fill is-${barTone}`}
                    style={{ width: `${percent === null ? 0 : Math.min(100, Math.max(0, percent))}%` }}
                  />
                </div>
                <div className="router-usage-limit">
                  {limit === null || limit === undefined
                    ? t("router.usageUnlimited")
                    : t("router.usageLimitLabel", {
                        spent: formatRouterUsd(spent, 4),
                        limit: formatRouterUsd(limit, 2),
                      })}
                  {rawPercent !== null ? <span className="router-usage-percent"> · {formatRouterPercent(rawPercent)}</span> : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="router-usage-models">
          <div className="router-usage-models-head">
            <span>{t("router.usageByModel")}</span>
            <span className="router-usage-estimated">{t("router.usageEstimated")}</span>
          </div>
          {modelRows.length === 0 ? (
            <div className="router-empty-inline">{t("router.usageNoModels")}</div>
          ) : (
            modelRows.map(([model, bucket]) => (
              <div key={model} className="router-usage-model-row" data-model={model}>
                <span className="router-usage-model-name">{model}</span>
                <span className="router-usage-model-tokens">{formatRouterTokens(bucket.totalTokens)} tok</span>
                <span className="router-usage-model-requests">{bucket.requests} req</span>
                <span className="router-usage-model-cost">{formatRouterUsd(bucket.costUsd, 4)}</span>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="router-section router-rules-section" aria-label={t("router.rulesTitle")}>
        <div className="router-section-head">
          <div>
            <h4 className="router-section-title">
              <IconBolt size={16} aria-hidden="true" /> {t("router.rulesTitle")}
            </h4>
            <p className="router-section-desc">{t("router.rulesSubtitle")}</p>
          </div>
          <div className="router-section-actions">
            <span className="router-rules-count">{t("router.rulesCount", { count: config.rules.length, max: ROUTER_MAX_RULES })}</span>
            <button
              type="button"
              className="btn btn-primary btn-small router-rule-add"
              onClick={openCreateRule}
              disabled={config.rules.length >= ROUTER_MAX_RULES || Boolean(ruleDraft && !ruleDraft.id)}
            >
              <IconPlus size={14} aria-hidden="true" /> {t("router.ruleCreate")}
            </button>
          </div>
        </div>

        {ruleDraft ? (
          <div className="router-rule-editor" data-editing={ruleDraft.id ? "true" : "false"}>
            <div className="router-editor-head">
              <h5 className="router-editor-title">{ruleDraft.id ? t("router.ruleEditTitle") : t("router.ruleCreateTitle")}</h5>
              <button type="button" className="router-icon-btn" onClick={() => setRuleDraft(null)} aria-label={t("router.cancel")}>
                <IconX size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="router-editor-grid">
              <label className="router-field router-field-wide">
                <span className="router-field-label">{t("router.ruleName")}</span>
                <input
                  type="text"
                  className="router-input router-rule-name-input"
                  value={ruleDraft.name}
                  maxLength={80}
                  placeholder={t("router.ruleNamePlaceholder")}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, name: event.target.value, error: "" })}
                />
              </label>
              <label className="router-field">
                <span className="router-field-label">{t("router.rulePriority")}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="router-input router-rule-priority-input"
                  value={ruleDraft.priority}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, priority: event.target.value, error: "" })}
                />
                <span className="router-field-hint">{t("router.rulePriorityHint")}</span>
              </label>
              <div className="router-field">
                <span className="router-field-label">{t("router.ruleTask")}</span>
                <HarnessSelect
                  value={ruleDraft.task}
                  options={taskOptions}
                  onChange={(value) => setRuleDraft({ ...ruleDraft, task: value, error: "" })}
                  className="router-rule-task-select"
                  ariaLabel={t("router.ruleTask")}
                  data-router-select="task"
                />
              </div>
              <label className="router-field router-field-wide">
                <span className="router-field-label">{t("router.ruleKeywords")}</span>
                <textarea
                  className="router-input router-textarea router-rule-keywords-input"
                  rows={2}
                  value={ruleDraft.keywords}
                  placeholder={t("router.ruleKeywordsPlaceholder")}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, keywords: event.target.value, error: "" })}
                />
                <span className="router-field-hint">{t("router.ruleKeywordsHint")}</span>
              </label>
              <label className="router-field">
                <span className="router-field-label">{t("router.ruleMinContext")}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="router-input router-rule-min-context"
                  value={ruleDraft.minContext}
                  placeholder={t("router.optional")}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, minContext: event.target.value, error: "" })}
                />
              </label>
              <label className="router-field">
                <span className="router-field-label">{t("router.ruleMaxContext")}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="router-input router-rule-max-context"
                  value={ruleDraft.maxContext}
                  placeholder={t("router.optional")}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, maxContext: event.target.value, error: "" })}
                />
              </label>
              <div className="router-field">
                <span className="router-field-label">{t("router.ruleTargetProvider")}</span>
                <HarnessSelect
                  value={ruleDraft.provider}
                  options={providerOptions}
                  onChange={(value) => {
                    const nextModels = catalog.filter((model) => !value || model.provider === value).map((model) => model.id);
                    const keepModel = ruleDraft.modelId && (nextModels.includes(ruleDraft.modelId) || !value);
                    setRuleDraft({
                      ...ruleDraft,
                      provider: value,
                      modelId: keepModel ? ruleDraft.modelId : "",
                      error: "",
                    });
                  }}
                  className="router-rule-provider-select"
                  ariaLabel={t("router.ruleTargetProvider")}
                  data-router-select="provider"
                />
              </div>
              <div className="router-field">
                <span className="router-field-label">{t("router.ruleTargetModel")}</span>
                <HarnessSelect
                  value={ruleDraft.modelId}
                  options={modelOptionsFor(ruleDraft.provider, ruleDraft.modelId || undefined)}
                  onChange={(value) => setRuleDraft({ ...ruleDraft, modelId: value, error: "" })}
                  className="router-rule-model-select"
                  ariaLabel={t("router.ruleTargetModel")}
                  data-router-select="model"
                />
              </div>
              <div className="router-field">
                <span className="router-field-label">{t("router.ruleThinking")}</span>
                <HarnessSelect
                  value={ruleDraft.thinking}
                  options={thinkingOptions}
                  onChange={(value) => setRuleDraft({ ...ruleDraft, thinking: value, error: "" })}
                  className="router-rule-thinking-select"
                  ariaLabel={t("router.ruleThinking")}
                  data-router-select="thinking"
                />
              </div>
              <div className="router-field router-field-wide">
                <span className="router-field-label">{t("router.ruleFallbacks")}</span>
                <div className="router-fallback-list">
                  {ruleDraft.fallback.map((key, index) => (
                    <div key={`${index}-${key}`} className="router-fallback-row">
                      <HarnessSelect
                        value={key}
                        options={fallbackOptions}
                        onChange={(value) => {
                          const next = [...ruleDraft.fallback];
                          next[index] = value;
                          setRuleDraft({ ...ruleDraft, fallback: next, error: "" });
                        }}
                        className="router-fallback-select"
                        ariaLabel={t("router.ruleFallbackN", { index: index + 1 })}
                        data-router-select="fallback"
                      />
                      <button
                        type="button"
                        className="router-icon-btn router-fallback-remove"
                        onClick={() => setRuleDraft({ ...ruleDraft, fallback: ruleDraft.fallback.filter((_item, i) => i !== index), error: "" })}
                        aria-label={t("router.removeFallback")}
                      >
                        <IconTrash size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="btn btn-ghost btn-small router-fallback-add"
                    onClick={() => setRuleDraft({ ...ruleDraft, fallback: [...ruleDraft.fallback, ""], error: "" })}
                    disabled={ruleDraft.fallback.length >= ROUTER_MAX_FALLBACKS}
                  >
                    <IconPlus size={13} aria-hidden="true" /> {t("router.addFallback")}
                  </button>
                </div>
                <span className="router-field-hint">{t("router.ruleFallbacksHint")}</span>
              </div>
              <div className="router-field router-field-wide">
                <span className="router-field-label">{t("router.rulePricing")}</span>
                <span className="router-model-cost" data-has-pricing={previewPricingKnown ? "true" : "false"}>
                  {previewPricingText}
                </span>
              </div>
            </div>
            {ruleDraft.error ? (
              <div className="router-rule-editor-error" role="alert">
                <IconAlertTriangle size={14} aria-hidden="true" /> {ruleDraft.error}
              </div>
            ) : null}
            <div className="router-editor-actions">
              <button type="button" className="btn btn-primary btn-small router-rule-save" onClick={() => void saveRuleDraft()} disabled={routerSaving}>
                {t("router.save")}
              </button>
              <button type="button" className="btn btn-ghost btn-small router-rule-cancel" onClick={() => setRuleDraft(null)}>
                {t("router.cancel")}
              </button>
            </div>
          </div>
        ) : null}

        {config.rules.length === 0 ? (
          <div className="router-empty">
            <IconRoute size={22} aria-hidden="true" />
            <div className="router-empty-title">{t("router.rulesEmptyTitle")}</div>
            <div className="router-empty-desc">{t("router.rulesEmptyDesc")}</div>
            <button type="button" className="btn btn-primary btn-small router-rules-empty-add" onClick={openCreateRule}>
              <IconPlus size={14} aria-hidden="true" /> {t("router.ruleCreate")}
            </button>
          </div>
        ) : (
          <div className="router-rules-list">
            {config.rules.map((rule) => (
              <article key={rule.id} className="router-rule-card" data-rule-id={rule.id} data-enabled={rule.enabled}>
                <div className="router-rule-card-head">
                  <div className="router-rule-title-wrap">
                    <span className="router-rule-name">{rule.name}</span>
                    <span className="router-rule-priority">{t("router.rulePriorityValue", { priority: rule.priority })}</span>
                    {!rule.enabled ? <span className="router-rule-off-badge">{t("router.ruleDisabledBadge")}</span> : null}
                  </div>
                  <div className="router-rule-actions">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      aria-label={`${t("router.ruleEnabled")}: ${rule.name}`}
                      className={`router-toggle router-rule-toggle ${rule.enabled ? "is-on" : ""}`}
                      data-rule-toggle={rule.id}
                      onClick={() => void toggleRule(rule)}
                      disabled={routerSaving}
                    >
                      <span className="router-toggle-track" aria-hidden="true">
                        <span className="router-toggle-thumb" />
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small router-rule-edit"
                      onClick={() => setRuleDraft(draftFromRule(rule))}
                      aria-label={`${t("router.ruleEdit")}: ${rule.name}`}
                    >
                      <IconEdit size={13} aria-hidden="true" /> {t("router.ruleEdit")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small router-rule-delete"
                      onClick={() => setConfirm({ kind: "delete-rule", rule })}
                      aria-label={`${t("router.ruleDelete")}: ${rule.name}`}
                    >
                      <IconTrash size={13} aria-hidden="true" /> {t("router.ruleDelete")}
                    </button>
                  </div>
                </div>
                <div className="router-match-chips">
                  {rule.match?.task ? <span className="router-chip router-chip-task">{t("router.chipTask", { task: taskLabel(rule.match.task) })}</span> : null}
                  {(rule.match?.keywords || []).map((keyword) => (
                    <span key={keyword} className="router-chip router-chip-keyword">
                      “{keyword}”
                    </span>
                  ))}
                  {rule.match?.minContextTokens !== undefined ? (
                    <span className="router-chip router-chip-context">{t("router.chipMinContext", { tokens: formatRouterTokens(rule.match.minContextTokens) })}</span>
                  ) : null}
                  {rule.match?.maxContextTokens !== undefined ? (
                    <span className="router-chip router-chip-context">{t("router.chipMaxContext", { tokens: formatRouterTokens(rule.match.maxContextTokens) })}</span>
                  ) : null}
                  {rule.match?.provider ? (
                    <span className="router-chip router-chip-provider">{t("router.chipProvider", { provider: rule.match.provider })}</span>
                  ) : null}
                  {rule.match?.modelPattern ? (
                    <span className="router-chip router-chip-pattern">{t("router.chipModelPattern", { pattern: rule.match.modelPattern })}</span>
                  ) : null}
                  {!rule.match?.task &&
                  !(rule.match?.keywords && rule.match.keywords.length) &&
                  rule.match?.minContextTokens === undefined &&
                  rule.match?.maxContextTokens === undefined &&
                  !rule.match?.provider &&
                  !rule.match?.modelPattern ? (
                    <span className="router-chip router-chip-any">{t("router.chipAny")}</span>
                  ) : null}
                </div>
                <div className="router-rule-meta">
                  <span className="router-rule-target">
                    {t("router.ruleTargetLabel", {
                      target:
                        rule.target?.provider || rule.target?.modelId
                          ? `${rule.target?.provider || t("router.anyProvider")}/${rule.target?.modelId || t("router.anyModel")}`
                          : t("router.anyModel"),
                    })}
                    {rule.target?.thinking ? t("router.thinkingSuffix", { level: rule.target.thinking }) : ""}
                  </span>
                  <span className="router-rule-fallback">
                    {rule.fallback && rule.fallback.length > 0
                      ? t("router.ruleFallbackLabel", { models: rule.fallback.map((entry) => fallbackToKey(entry)).join(" → ") })
                      : t("router.ruleNoFallback")}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="router-section router-guard-section" aria-label={t("router.guardTitle")}>
        <div className="router-section-head">
          <div>
            <h4 className="router-section-title">
              <IconShieldCheck size={16} aria-hidden="true" /> {t("router.guardTitle")}
            </h4>
            <p className="router-section-desc">{t("router.guardSubtitle")}</p>
          </div>
          <span className={`router-state-pill is-${bothDisabled ? "disabled" : guardStatus === "downgrade" || guardStatus === "downgrade_unavailable" ? "downgrade" : guardStatus === "limit" ? "limit" : guardStatus === "warning" ? "warning" : guardStatus === "ok" ? "ok" : "disabled"}`} data-guard-state={guardStatus}>
            {t(guardStatusLabelKey(bothDisabled ? "disabled" : guardStatus))}
          </span>
        </div>

        <div className="router-guard-card">
          <div className="router-guard-grid">
            <label className="router-field">
              <span className="router-field-label">
                <IconCoin size={13} aria-hidden="true" /> {t("router.guardDailyLimit")}
              </span>
              <input
                type="text"
                inputMode="decimal"
                className="router-input router-guard-daily"
                value={guardDraft.daily}
                placeholder={t("router.guardUnlimitedPlaceholder")}
                onChange={(event) => {
                  setGuardDraft({ ...guardDraft, daily: event.target.value });
                  setGuardError("");
                }}
              />
              <span className="router-field-hint">{t("router.guardLimitHint")}</span>
            </label>
            <label className="router-field">
              <span className="router-field-label">
                <IconCoin size={13} aria-hidden="true" /> {t("router.guardMonthlyLimit")}
              </span>
              <input
                type="text"
                inputMode="decimal"
                className="router-input router-guard-monthly"
                value={guardDraft.monthly}
                placeholder={t("router.guardUnlimitedPlaceholder")}
                onChange={(event) => {
                  setGuardDraft({ ...guardDraft, monthly: event.target.value });
                  setGuardError("");
                }}
              />
              <span className="router-field-hint">{t("router.guardLimitHint")}</span>
            </label>
            <label className="router-field">
              <span className="router-field-label">
                <IconCpu size={13} aria-hidden="true" /> {t("router.guardSessionLimit")}
              </span>
              <input
                type="text"
                inputMode="decimal"
                className="router-input router-guard-session"
                value={guardDraft.session}
                placeholder={t("router.guardUnlimitedPlaceholder")}
                onChange={(event) => {
                  setGuardDraft({ ...guardDraft, session: event.target.value });
                  setGuardError("");
                }}
              />
              <span className="router-field-hint">{t("router.guardLimitHint")}</span>
            </label>
            <label className="router-field">
              <span className="router-field-label">
                <IconGauge size={13} aria-hidden="true" /> {t("router.guardWarnAt")}
              </span>
              <input
                type="text"
                inputMode="numeric"
                className="router-input router-guard-warn"
                value={guardDraft.warnAt}
                onChange={(event) => {
                  setGuardDraft({ ...guardDraft, warnAt: event.target.value });
                  setGuardError("");
                }}
              />
              <span className="router-field-hint">{t("router.guardWarnHint")}</span>
            </label>
            <div className="router-field">
              <span className="router-field-label">{t("router.guardAction")}</span>
              <HarnessSelect
                value={guardDraft.action}
                options={actionOptions}
                onChange={(value) => {
                  setGuardDraft({ ...guardDraft, action: value as RouterGuardAction });
                  setGuardError("");
                }}
                className="router-guard-action-select"
                ariaLabel={t("router.guardAction")}
                data-router-select="guard-action"
              />
              <span className="router-field-hint">{t("router.guardActionHint")}</span>
            </div>
            <div className="router-field router-field-wide">
              <span className="router-field-label">{t("router.guardDowngradeModel")}</span>
              <HarnessSelect
                value={guardDraft.downgrade}
                options={downgradeOptions}
                onChange={(value) => {
                  setGuardDraft({ ...guardDraft, downgrade: value });
                  setGuardError("");
                }}
                className="router-guard-downgrade-select"
                ariaLabel={t("router.guardDowngradeModel")}
                data-router-select="guard-downgrade"
              />
              <span className="router-field-hint">{t("router.guardDowngradeHint")}</span>
            </div>
          </div>

          {guardError ? (
            <div className="router-guard-error" role="alert">
              <IconAlertTriangle size={14} aria-hidden="true" /> {guardError}
            </div>
          ) : null}

          <div className="router-guard-footer">
            <div className="router-guard-note">
              <IconLock size={14} aria-hidden="true" />
              <span>{t("router.guardNote")}</span>
            </div>
            <div className="router-guard-actions">
              <button type="button" className="btn btn-ghost btn-small router-guard-reset" onClick={() => setConfirm({ kind: "reset-usage" })}>
                <IconTrash size={14} aria-hidden="true" /> {t("router.resetUsage")}
              </button>
              <button type="button" className="btn btn-primary btn-small router-guard-save" onClick={() => void saveGuard()} disabled={routerSaving}>
                {t("router.saveGuard")}
              </button>
            </div>
          </div>
        </div>

        <div className="router-guard-usage-line">
          {summary
            ? t("router.guardUsageSummary", {
                today: formatRouterUsd(summary.today.costUsd, 4),
                month: formatRouterUsd(summary.month.costUsd, 4),
                session: formatRouterUsd(summary.session.costUsd, 4),
              })
            : t("router.usageNoModels")}
        </div>
      </section>

      <section className="router-section router-preview-section" aria-label={t("router.previewTitle")}>
        <div className="router-section-head">
          <div>
            <h4 className="router-section-title">
              <IconSparkles size={16} aria-hidden="true" /> {t("router.previewTitle")}
            </h4>
            <p className="router-section-desc">{t("router.previewSubtitle")}</p>
          </div>
        </div>
        <div className="router-preview-card">
          <label className="router-field">
            <span className="router-field-label">{t("router.previewPromptLabel")}</span>
            <textarea
              className="router-input router-textarea router-preview-prompt"
              rows={3}
              value={previewPrompt}
              placeholder={t("router.previewPromptPlaceholder")}
              onChange={(event) => {
                setPreviewPrompt(event.target.value);
                setPreviewError("");
              }}
            />
            <span className="router-field-hint">
              {t("router.previewPrivacy", { active: `${activeModel?.provider || "—"}/${activeModel?.id || "—"}` })}
            </span>
          </label>
          <div className="router-preview-actions">
            <button type="button" className="btn btn-primary btn-small router-preview-btn" onClick={() => void runPreview()} disabled={previewRunning}>
              {previewRunning ? t("router.previewRunning") : t("router.previewRun")}
            </button>
            {previewResult ? (
              <button
                type="button"
                className="btn btn-ghost btn-small router-preview-clear"
                onClick={() => {
                  setPreviewResult(null);
                  setPreviewError("");
                }}
              >
                {t("router.previewClear")}
              </button>
            ) : null}
          </div>
          {previewError ? (
            <div className="router-preview-error" role="alert">
              <IconAlertTriangle size={14} aria-hidden="true" /> {previewError}
            </div>
          ) : null}
          {previewResult ? (
            <div
              className="router-preview-result"
              data-decision={previewResult.decision}
              data-reason-code={previewResult.reasonCode}
              data-task={previewResult.task}
            >
              <div className="router-preview-result-head">
                <span className={`router-preview-decision is-${previewResult.decision}`}>
                  {t(`router.decision_${previewResult.decision}`)}
                </span>
                <span className="router-preview-code">{previewResult.reasonCode}</span>
              </div>
              <div className="router-preview-grid">
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewTarget")}</span>
                  <span className="router-preview-value router-preview-target">
                    {previewResult.target
                      ? `${previewResult.target.provider}/${previewResult.target.modelId}${previewResult.target.thinking ? t("router.thinkingSuffix", { level: previewResult.target.thinking }) : ""}`
                      : t("router.previewNoTarget")}
                  </span>
                </div>
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewReason")}</span>
                  <span className="router-preview-value router-preview-reason">{previewResult.reason}</span>
                </div>
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewMatchedRule")}</span>
                  <span className="router-preview-value router-preview-rule">
                    {previewResult.matchedRuleId
                      ? `${config.rules.find((rule) => rule.id === previewResult.matchedRuleId)?.name || previewResult.matchedRuleId} (${previewResult.matchedRuleId})`
                      : t("router.previewNoRule")}
                  </span>
                </div>
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewTask")}</span>
                  <span className="router-preview-value router-preview-task">{taskLabel(previewResult.task)}</span>
                </div>
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewFallback")}</span>
                  <span className="router-preview-value router-preview-fallback">
                    {previewResult.fallbackUsed
                      ? t("router.previewFallbackUsed", {
                          chain: previewResult.candidates
                            .filter((candidate) => candidate.source === "rule" || candidate.source === "fallback")
                            .map((candidate) => `${candidate.provider}/${candidate.modelId}${candidate.available ? "" : ` (${t("router.unavailable")})`}`)
                            .join(" → ") || "—",
                        })
                      : previewResult.candidates.some((candidate) => candidate.source === "fallback")
                        ? t("router.previewFallbackSkipped", {
                            chain: previewResult.candidates
                              .filter((candidate) => candidate.source === "rule" || candidate.source === "fallback" || candidate.source === "default")
                              .map((candidate) => `${candidate.provider}/${candidate.modelId}${candidate.available ? "" : ` (${t("router.unavailable")})`}`)
                              .join(" → "),
                          })
                        : t("router.previewFallbackNone")}
                  </span>
                </div>
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewGuard")}</span>
                  <span className="router-preview-value router-preview-guard">
                    {previewResult.guard.status === "disabled"
                      ? t("router.previewGuardDisabled")
                      : previewResult.guard.period && previewResult.guard.limitUsd !== null
                        ? t("router.previewGuardStatus", {
                            status: t(guardStatusLabelKey(previewResult.guard.status)),
                            period: t(`router.period${previewResult.guard.period.charAt(0).toUpperCase()}${previewResult.guard.period.slice(1)}`),
                            spent: formatRouterUsd(previewResult.guard.spentUsd, 4),
                            limit: formatRouterUsd(previewResult.guard.limitUsd, 2),
                          })
                        : t("router.previewGuardUnlimited", { status: t(guardStatusLabelKey(previewResult.guard.status)) })}
                  </span>
                </div>
                <div className="router-preview-row">
                  <span className="router-preview-label">{t("router.previewCost")}</span>
                  <span className="router-preview-value router-preview-cost">
                    {previewResult.estimatedCostUsd === null
                      ? t("router.previewCostUnknown")
                      : t("router.previewCostValue", { cost: formatRouterUsd(previewResult.estimatedCostUsd, 6) })}
                  </span>
                </div>
              </div>
              <p className="router-preview-note">{t("router.previewNote")}</p>
            </div>
          ) : null}
        </div>
      </section>

      {confirm ? (
        <div className="router-confirm-overlay" onClick={() => setConfirm(null)}>
          <div
            ref={confirmDialogRef}
            className="router-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="router-confirm-title"
            aria-describedby="router-confirm-desc"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <h4 id="router-confirm-title" className="router-confirm-title">
              {confirm.kind === "reset-usage" ? t("router.usageResetTitle") : t("router.ruleDeleteTitle")}
            </h4>
            <p className="router-confirm-desc" id="router-confirm-desc">
              {confirm.kind === "reset-usage"
                ? t("router.usageResetDesc")
                : t("router.ruleDeleteDesc", { name: confirm.rule.name })}
            </p>
            <div className="router-confirm-actions">
              <button
                ref={confirmCancelRef}
                type="button"
                className="btn btn-ghost btn-small router-confirm-cancel"
                onClick={() => setConfirm(null)}
              >
                {t("router.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-small btn-danger router-confirm-accept"
                onClick={() => void acceptConfirm()}
              >
                {confirm.kind === "reset-usage" ? t("router.usageResetConfirm") : t("router.ruleDeleteConfirm")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconDatabase,
  IconPlus,
  IconRefresh,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { getI18nMeta, useI18n } from "../lib/i18n";
import { Spinner } from "./Spinner";
import { EmptyState, ProgressBar } from "./ui";
import {
  CONTEXT_BUCKET_META,
  formatPercent,
  formatTokenCount,
  type ContextBreakdownBucket,
  type ContextBreakdownResult,
  type ContextBreakdownSource,
} from "../lib/context-breakdown";

const SOURCE_KEYS: Record<ContextBreakdownSource, string> = {
  actual: "context.actual",
  estimated: "context.estimated",
  mixed: "context.mixed",
};

const SOURCE_DESC_KEYS: Record<ContextBreakdownSource, string> = {
  actual: "context.sourceDesc.actual",
  estimated: "context.sourceDesc.estimated",
  mixed: "context.sourceDesc.mixed",
};

function formatUpdatedAt(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit" };
  try {
    return new Intl.DateTimeFormat(getI18nMeta().locale || "en", options).format(date);
  } catch {
    try {
      return new Intl.DateTimeFormat("en", options).format(date);
    } catch {
      return "";
    }
  }
}

function bucketColor(bucket: ContextBreakdownBucket): string {
  if (bucket.color) return bucket.color;
  const meta = CONTEXT_BUCKET_META[bucket.id as keyof typeof CONTEXT_BUCKET_META];
  return meta?.color || "var(--muted)";
}

function bucketLabel(bucket: ContextBreakdownBucket, t: (key: string) => string): string {
  const key = `context.bucket.${bucket.id}`;
  const translated = t(key);
  if (translated && translated !== key) return translated;
  if (bucket.label) return bucket.label;
  const meta = CONTEXT_BUCKET_META[bucket.id as keyof typeof CONTEXT_BUCKET_META];
  return meta?.label || String(bucket.id);
}

function SourceBadge({ source }: { source: ContextBreakdownSource }) {
  const { t } = useI18n();
  return (
    <span
      className={`context-breakdown-source is-${source}`}
      data-source={source}
      title={t(SOURCE_DESC_KEYS[source])}
    >
      {t(SOURCE_KEYS[source]) || source}
    </span>
  );
}

function Hero({
  breakdown,
  loading,
  onRefresh,
  onClose,
}: {
  breakdown: ContextBreakdownResult | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { t, tp } = useI18n();
  const percentText = breakdown ? formatPercent(breakdown.usedPercent, 1) : "—";
  const usedText = breakdown ? formatTokenCount(breakdown.usedTokens) : "—";
  const windowText = breakdown ? formatTokenCount(breakdown.contextWindow) : "—";
  const updated = formatUpdatedAt(breakdown?.generatedAt);
  return (
    <header className="context-breakdown-hero">
      <div className="context-breakdown-hero-main">
        <div className="context-breakdown-eyebrow">
          <span>{t("context.title")}</span>
          {breakdown ? (
            <SourceBadge source={breakdown.source} />
          ) : loading ? (
            <span className="context-breakdown-source is-loading">{t("context.loadingBadge")}</span>
          ) : null}
        </div>
        <div className="context-breakdown-percent-row">
          <span className="context-breakdown-percent">{percentText}</span>
          <span className="context-breakdown-percent-label">
            {t("context.ofWindow", { window: windowText })}
          </span>
        </div>
        <div className="context-breakdown-tokens">
          <span>{t("context.tokens", { used: usedText, window: windowText })}</span>
          {breakdown?.messagesCount != null && (
            <span className="context-breakdown-token-meta">
              · {tp("context.messagesCount", breakdown.messagesCount)}
            </span>
          )}
          {updated && <span className="context-breakdown-token-meta">· {t("context.updated", { time: updated })}</span>}
        </div>
      </div>
      <div className="context-breakdown-actions">
        <button
          type="button"
          className="btn btn-ghost btn-small context-breakdown-refresh"
          onClick={onRefresh}
          disabled={loading}
          aria-label={t("context.refreshAria")}
          title={t("context.refreshAria")}
        >
          {loading ? <Spinner size={13} /> : <IconRefresh size={14} />}
          <span>{t("context.refresh")}</span>
        </button>
        <button
          type="button"
          className="icon-btn context-breakdown-close"
          onClick={onClose}
          aria-label={t("context.closeAria")}
          title={t("context.closeTitle")}
        >
          <IconX size={16} />
        </button>
      </div>
    </header>
  );
}

function CompositionBar({ breakdown }: { breakdown: ContextBreakdownResult }) {
  const { t } = useI18n();
  const window = breakdown.contextWindow;
  const usedWidth = window > 0 ? Math.min(100, (breakdown.usedTokens / window) * 100) : 0;
  const freeWidth = window > 0 ? Math.min(Math.max(0, 100 - usedWidth), (breakdown.freeTokens / window) * 100) : 0;
  const bufferWidth = window > 0 ? Math.min(100, (breakdown.autocompactBuffer / window) * 100) : 0;
  const limitPct =
    window > 0 && breakdown.compactionLimit != null
      ? Math.min(100, Math.max(0, (breakdown.compactionLimit / window) * 100))
      : Math.max(0, 100 - bufferWidth);
  const positiveBuckets = breakdown.buckets.filter((bucket) => bucket.tokens > 0);
  const freePercent = window > 0 ? (breakdown.freeTokens / window) * 100 : 0;
  const bufferPercent = window > 0 ? (breakdown.autocompactBuffer / window) * 100 : 0;
  const usedPercentValue = Number.isFinite(breakdown.usedPercent)
    ? Math.max(0, Math.min(100, breakdown.usedPercent))
    : 0;

  return (
    <section className="context-breakdown-bar-card" aria-label={t("context.windowCompositionAria")}>
      <div className="context-breakdown-bar-head">
        <span className="context-breakdown-bar-title">{t("context.windowComposition")}</span>
        <span className="context-breakdown-bar-summary">
          {t("context.usedFree", {
            used: formatTokenCount(breakdown.usedTokens),
            free: formatTokenCount(breakdown.freeTokens),
          })}
          {breakdown.autocompactBuffer > 0 ? ` · ${formatTokenCount(breakdown.autocompactBuffer)} ${t("context.buffer")}` : ""}
        </span>
      </div>
      <div
        className="context-breakdown-bar"
        role="progressbar"
        aria-label={t("context.barAria", {
          used: formatTokenCount(breakdown.usedTokens),
          window: formatTokenCount(window),
          percent: formatPercent(breakdown.usedPercent, 1),
          free: formatTokenCount(breakdown.freeTokens),
          buffer: formatTokenCount(breakdown.autocompactBuffer),
        })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(usedPercentValue * 10) / 10}
      >
        <div
          className="context-breakdown-bar-free"
          style={{ insetInlineStart: `${usedWidth}%`, width: `${freeWidth}%` }}
          title={t("context.freeTitle", {
            tokens: formatTokenCount(breakdown.freeTokens),
            percent: formatPercent(freePercent, 1),
          })}
        />
        {breakdown.autocompactBuffer > 0 && (
          <div
            className="context-breakdown-bar-buffer"
            style={{ insetInlineStart: `${limitPct}%`, width: `${bufferWidth}%` }}
            title={t("context.bufferTitle", {
              tokens: formatTokenCount(breakdown.autocompactBuffer),
              percent: formatPercent(bufferPercent, 1),
              limit: formatTokenCount(breakdown.compactionLimit ?? window),
            })}
          >
            {bufferWidth >= 11 && <span className="context-breakdown-bar-buffer-label">{t("context.buffer")}</span>}
          </div>
        )}
        {breakdown.autocompactBuffer > 0 && (
          <div
            className="context-breakdown-bar-threshold"
            style={{ insetInlineStart: `${limitPct}%` }}
            title={t("context.thresholdBarTitle", {
              tokens: formatTokenCount(breakdown.compactionLimit ?? Math.max(0, window - breakdown.autocompactBuffer)),
            })}
          />
        )}
        <div className="context-breakdown-bar-used" style={{ width: `${usedWidth}%` }}>
          {positiveBuckets.map((bucket) => {
            const width = window > 0 ? (bucket.tokens / window) * 100 : 0;
            return (
              <div
                key={bucket.id}
                className="context-breakdown-seg"
                data-bucket={bucket.id}
                style={{ width: `${width}%`, background: bucketColor(bucket) }}
                title={t("context.segmentTitle", {
                  label: bucketLabel(bucket, t),
                  tokens: formatTokenCount(bucket.tokens),
                  percent: formatPercent(bucket.percent, 1),
                })}
              />
            );
          })}
        </div>
      </div>
      <div className="context-breakdown-bar-scale" aria-hidden="true">
        <span>0</span>
        <span>
          {formatTokenCount(window)} {t("context.tokensUnit")}
        </span>
      </div>
      <div className="context-breakdown-legend">
        {positiveBuckets.map((bucket) => (
          <div key={bucket.id} className="context-breakdown-legend-item" data-bucket={bucket.id}>
            <span className="context-breakdown-legend-dot" style={{ background: bucketColor(bucket) }} />
            <span className="context-breakdown-legend-label">{bucketLabel(bucket, t)}</span>
            <span className="context-breakdown-legend-value">{formatTokenCount(bucket.tokens)}</span>
            <span className="context-breakdown-legend-percent">{formatPercent(bucket.percent, 1)}</span>
          </div>
        ))}
        <div className="context-breakdown-legend-item is-free" data-bucket="free">
          <span className="context-breakdown-legend-dot is-free" />
          <span className="context-breakdown-legend-label">{t("context.freeSpace")}</span>
          <span className="context-breakdown-legend-value">{formatTokenCount(breakdown.freeTokens)}</span>
          <span className="context-breakdown-legend-percent">{formatPercent(freePercent, 1)}</span>
        </div>
        {breakdown.autocompactBuffer > 0 && (
          <div className="context-breakdown-legend-item is-buffer" data-bucket="autocompact_buffer">
            <span className="context-breakdown-legend-dot is-buffer" />
            <span className="context-breakdown-legend-label">{t("context.autoCompactBuffer")}</span>
            <span className="context-breakdown-legend-value">{formatTokenCount(breakdown.autocompactBuffer)}</span>
            <span className="context-breakdown-legend-percent">{formatPercent(bufferPercent, 1)}</span>
          </div>
        )}
      </div>
    </section>
  );
}

function BucketCard({
  bucket,
  maxBucketTokens,
  expanded,
  onToggle,
}: {
  bucket: ContextBreakdownBucket;
  maxBucketTokens: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t, tp } = useI18n();
  const color = bucketColor(bucket);
  const label = bucketLabel(bucket, t);
  const barWidth = bucket.tokens > 0 && maxBucketTokens > 0 ? Math.max(1.5, (bucket.tokens / maxBucketTokens) * 100) : 0;
  const percentValue = Number.isFinite(bucket.percent) ? Math.max(0, Math.min(100, bucket.percent)) : 0;
  const items = bucket.items || [];
  const itemsId = `context-breakdown-items-${bucket.id}`;
  return (
    <article
      className={`context-breakdown-bucket ${bucket.tokens === 0 ? "is-empty" : ""} ${expanded ? "is-expanded" : ""}`}
      data-bucket={bucket.id}
    >
      <div className="context-breakdown-bucket-head">
        <span className="context-breakdown-bucket-dot" style={{ background: color }} />
        <div className="context-breakdown-bucket-title-wrap">
          <div className="context-breakdown-bucket-title">
            <span>{label}</span>
            {bucket.estimated && bucket.tokens > 0 && (
              <span className="context-breakdown-badge is-estimated" title={t("context.estimatedTitle")}>
                {t("context.estimated")}
              </span>
            )}
          </div>
          {bucket.note && <div className="context-breakdown-bucket-note">{bucket.note}</div>}
        </div>
        <div className="context-breakdown-bucket-numbers">
          <span className="context-breakdown-bucket-tokens">{formatTokenCount(bucket.tokens)}</span>
          <span className="context-breakdown-bucket-percent">{formatPercent(bucket.percent, 1)}</span>
        </div>
      </div>
      <ProgressBar
        bare
        barAs="span"
        className="context-breakdown-bucket-bar"
        value={percentValue}
        fillPercent={barWidth}
        barStyle={{ background: color }}
        role="progressbar"
        aria-label={t("context.segmentTitle", {
          label,
          tokens: formatTokenCount(bucket.tokens),
          percent: formatPercent(bucket.percent, 1),
        })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percentValue * 10) / 10}
      />
      {items.length > 0 && (
        <>
          <button
            type="button"
            className="context-breakdown-bucket-toggle"
            aria-expanded={expanded}
            aria-controls={itemsId}
            onClick={onToggle}
            title={expanded ? t("context.hideDetails", { label }) : t("context.showDetails", { label })}
          >
            {expanded ? <IconChevronDown size={13} className="rtl-flip" /> : <IconChevronRight size={13} className="rtl-flip" />}
            <span>{tp("context.itemsCount", items.length)}</span>
          </button>
          {expanded && (
            <ul className="context-breakdown-items" id={itemsId}>
              {items.map((item, index) => (
                <li className="context-breakdown-item" key={`${item.label}-${index}`}>
                  <span className="context-breakdown-item-main">
                    <span className="context-breakdown-item-label" title={item.detail || item.label}>
                      {item.label}
                    </span>
                    {item.detail && <span className="context-breakdown-item-detail">{item.detail}</span>}
                  </span>
                  <span className="context-breakdown-item-tokens">{formatTokenCount(item.tokens)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </article>
  );
}

export function ContextBreakdown() {
  const { t, tp } = useI18n();
  const breakdown = useApp((s) => s.contextBreakdown);
  const loading = useApp((s) => s.contextBreakdownLoading);
  const error = useApp((s) => s.contextBreakdownError);
  const loadContextBreakdown = useApp((s) => s.loadContextBreakdown);
  const refreshContextBreakdown = useApp((s) => s.refreshContextBreakdown);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const modelProvider = useApp((s) => s.model?.provider || "");
  const modelId = useApp((s) => s.model?.id || "");
  const rpcStatus = useApp((s) => s.rpcStatus);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const compactSession = useApp((s) => s.compactSession);
  const newChat = useApp((s) => s.newChat);
  const setModal = useApp((s) => s.setModal);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [expandedInitialized, setExpandedInitialized] = useState(false);
  const wasCompacting = useRef(false);

  useEffect(() => {
    void loadContextBreakdown();
  }, [loadContextBreakdown, activeSessionPath, modelProvider, modelId]);

  useEffect(() => {
    if (compacting) {
      wasCompacting.current = true;
      return;
    }
    if (wasCompacting.current) {
      wasCompacting.current = false;
      void loadContextBreakdown();
    }
  }, [compacting, loadContextBreakdown]);

  // Keep the first run collapsed; reset expansion when switching sessions.
  useEffect(() => {
    if (!expandedInitialized) {
      setExpandedInitialized(true);
      return;
    }
    setExpanded({});
  }, [activeSessionPath, expandedInitialized]);

  const contextWindow = breakdown?.contextWindow ?? 0;
  const usedPercent = breakdown?.usedPercent ?? 0;
  const usedTokens = breakdown?.usedTokens ?? 0;
  const freeTokens = breakdown?.freeTokens ?? 0;
  const bufferTokens = breakdown?.autocompactBuffer ?? 0;
  const limit = breakdown?.compactionLimit ?? Math.max(0, contextWindow - bufferTokens);
  const autoCompactOn = breakdown?.autocompactEnabled !== false;
  const atThreshold = contextWindow > 0 && usedTokens >= limit && bufferTokens > 0;
  const highUsage = contextWindow > 0 && (usedPercent >= 85 || (autoCompactOn && atThreshold));
  const canCompact = rpcStatus === "ready" && !busy && !compacting && Boolean(activeSessionPath);
  const maxBucketTokens = useMemo(
    () => Math.max(1, ...(breakdown?.buckets || []).map((bucket) => bucket.tokens)),
    [breakdown?.buckets],
  );
  const warnings = breakdown?.warnings || [];
  const topTools = breakdown?.details?.topTools || [];
  const largestMessages = breakdown?.details?.largestMessages || [];

  const toggleBucket = (id: string) => {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  };

  return (
    <div
      className={`context-breakdown ${loading ? "is-loading" : ""}`}
      data-source={breakdown?.source || ""}
      data-generated-at={breakdown?.generatedAt || ""}
      aria-busy={loading || undefined}
    >
      <Hero
        breakdown={breakdown}
        loading={loading}
        onRefresh={() => void refreshContextBreakdown()}
        onClose={() => setModal(null)}
      />

      {error && (
        <div className="context-breakdown-error" role="alert">
          <IconAlertTriangle size={15} />
          <span className="context-breakdown-error-text">
            {error === "Context breakdown is unavailable in this build." ? t("context.errorUnavailable") : error}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-small context-breakdown-retry"
            onClick={() => void refreshContextBreakdown()}
            disabled={loading}
          >
            {loading ? <Spinner size={12} /> : <IconRefresh size={13} />}
            {t("context.retry")}
          </button>
        </div>
      )}

      {loading && !breakdown ? (
        <div className="context-breakdown-loading" role="status" aria-live="polite">
          <Spinner size={22} />
          <div className="context-breakdown-loading-title">{t("context.analyzing")}</div>
          <div className="context-breakdown-loading-copy">{t("context.loadingCopy")}</div>
        </div>
      ) : !breakdown ? (
        <EmptyState
          unstyled
          className="context-breakdown-empty"
          icon={<IconDatabase size={24} />}
          title={t("context.emptyTitle")}
          titleClassName="context-breakdown-empty-title"
          message={t("context.emptyCopy")}
          messageClassName="context-breakdown-empty-copy"
          action={
            <button
              type="button"
              className="btn btn-ghost btn-small context-breakdown-refresh"
              onClick={() => void refreshContextBreakdown()}
              disabled={loading}
            >
              <IconRefresh size={13} />
              {t("context.refresh")}
            </button>
          }
        />
      ) : contextWindow <= 0 ? (
        <EmptyState
          unstyled
          className="context-breakdown-empty"
          icon={<IconDatabase size={24} />}
          title={t("context.unavailableTitle")}
          titleClassName="context-breakdown-empty-title"
          message={t("context.unavailableCopy")}
          messageClassName="context-breakdown-empty-copy"
          action={
            <button
              type="button"
              className="btn btn-ghost btn-small context-breakdown-refresh"
              onClick={() => void refreshContextBreakdown()}
              disabled={loading}
            >
              <IconRefresh size={13} />
              {t("context.refresh")}
            </button>
          }
        />
      ) : (
        <>
          <CompositionBar breakdown={breakdown} />

          {highUsage && (
            <div className={`context-breakdown-hint ${atThreshold ? "is-threshold" : ""}`} role="note">
              <IconAlertTriangle size={16} />
              <div className="context-breakdown-hint-text">
                <strong>{atThreshold ? t("context.thresholdTitle") : t("context.fillingTitle")}</strong>{" "}
                {atThreshold ? t("context.thresholdCopy") : t("context.fillingCopy")}
              </div>
              <div className="context-breakdown-hint-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-small context-breakdown-compact"
                  onClick={() => void compactSession()}
                  disabled={!canCompact}
                  title={
                    canCompact
                      ? t("context.compactTitleAvailable")
                      : compacting
                        ? t("context.compactTitleRunning")
                        : t("context.compactTitleUnavailable")
                  }
                >
                  {compacting ? <Spinner size={13} /> : <IconSparkles size={13} />}
                  {compacting ? t("context.compacting") : t("context.compactNow")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small context-breakdown-new-chat"
                  onClick={() => void newChat()}
                  disabled={compacting}
                  title={t("context.newChatTitle")}
                >
                  <IconPlus size={13} />
                  {t("app.newChat")}
                </button>
              </div>
            </div>
          )}

          <section className="context-breakdown-buckets" aria-label={t("context.bucketsAria")}>
            {breakdown.buckets.map((bucket) => (
              <BucketCard
                key={bucket.id}
                bucket={bucket}
                maxBucketTokens={maxBucketTokens}
                expanded={Boolean(expanded[bucket.id])}
                onToggle={() => toggleBucket(bucket.id)}
              />
            ))}
          </section>

          <section className="context-breakdown-space" aria-label={t("context.reservedAria")}>
            <div className="context-breakdown-card context-breakdown-free" data-card="free">
              <div className="context-breakdown-card-label">{t("context.freeSpace")}</div>
              <div className="context-breakdown-card-value">
                {formatTokenCount(freeTokens)} <span>{t("context.tokensUnit")}</span>
              </div>
              <div className="context-breakdown-card-meta">
                {t("context.freeMeta", {
                  percent: formatPercent(contextWindow > 0 ? (freeTokens / contextWindow) * 100 : 0, 1),
                })}
              </div>
              <div className="context-breakdown-card-note">
                {!autoCompactOn
                  ? t("context.freeNoteOff")
                  : freeTokens > 0
                    ? t("context.freeNoteUsable", { tokens: formatTokenCount(limit) })
                    : t("context.freeNoteThreshold")}
              </div>
            </div>
            <div className="context-breakdown-card context-breakdown-buffer" data-card="buffer">
              <div className="context-breakdown-card-label">{t("context.autoCompactBuffer")}</div>
              <div className="context-breakdown-card-value">
                {formatTokenCount(bufferTokens)} <span>{t("context.tokensUnit")}</span>
              </div>
              <div className="context-breakdown-card-meta">
                {t("context.bufferMeta", {
                  percent: formatPercent(contextWindow > 0 ? (bufferTokens / contextWindow) * 100 : 0, 1),
                })}
              </div>
              <div className="context-breakdown-card-note">
                {!autoCompactOn
                  ? t("context.bufferNoteOff")
                  : bufferTokens > 0
                    ? t("context.bufferNoteTrigger", { tokens: formatTokenCount(limit) })
                    : t("context.bufferNoteNone")}
              </div>
            </div>
          </section>

          {(topTools.length > 0 || largestMessages.length > 0) && (
            <section className="context-breakdown-details" aria-label={t("context.sessionActivityAria")}>
              {topTools.length > 0 && (
                <div className="context-breakdown-detail-card context-breakdown-top-tools">
                  <div className="context-breakdown-detail-title">{t("context.topTools")}</div>
                  <ul className="context-breakdown-detail-list">
                    {topTools.map((tool) => (
                      <li key={tool.name} className="context-breakdown-detail-row">
                        <span className="context-breakdown-detail-name" title={tool.name}>
                          {tool.name}
                        </span>
                        <span className="context-breakdown-detail-meta">
                          {tp("context.callsCount", tool.calls)}
                        </span>
                        <span className="context-breakdown-detail-tokens">{formatTokenCount(tool.tokens)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {largestMessages.length > 0 && (
                <div className="context-breakdown-detail-card context-breakdown-largest">
                  <div className="context-breakdown-detail-title">{t("context.largestItems")}</div>
                  <ul className="context-breakdown-detail-list">
                    {largestMessages.map((item, index) => (
                      <li key={`${item.label}-${index}`} className="context-breakdown-detail-row">
                        <span className="context-breakdown-detail-name" title={item.preview || item.label}>
                          {item.label}
                        </span>
                        <span className="context-breakdown-detail-meta">{item.role}</span>
                        <span className="context-breakdown-detail-tokens">{formatTokenCount(item.tokens)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {warnings.length > 0 && (
            <div className="context-breakdown-warnings">
              {warnings.map((warning, index) => (
                <div className="context-breakdown-warning" key={`${warning}-${index}`}>
                  <IconAlertTriangle size={13} />
                  <span>{warning}</span>
                </div>
              ))}
            </div>
          )}

          <div className="context-breakdown-footnote">
            {t("context.footnote", { window: formatTokenCount(contextWindow) })}{" "}
            {breakdown.source === "mixed"
              ? t("context.footnoteMixed")
              : breakdown.source === "estimated"
                ? t("context.footnoteEstimated")
                : t("context.footnoteActual")}
          </div>
        </>
      )}
    </div>
  );
}

export default ContextBreakdown;

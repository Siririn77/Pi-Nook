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
import { Spinner } from "./Spinner";
import {
  CONTEXT_BUCKET_META,
  formatPercent,
  formatTokenCount,
  type ContextBreakdownBucket,
  type ContextBreakdownResult,
  type ContextBreakdownSource,
} from "../lib/context-breakdown";

const SOURCE_LABELS: Record<ContextBreakdownSource, string> = {
  actual: "Actual",
  estimated: "Estimated",
  mixed: "Mixed",
};

const SOURCE_DESCRIPTIONS: Record<ContextBreakdownSource, string> = {
  actual: "Usage total comes from Pi; bucket values are exact.",
  estimated: "No provider usage yet — estimated from the active session and context files.",
  mixed: "Pi reported the usage total; bucket values are estimated from the session and reconciled to match.",
};

function formatUpdatedAt(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function bucketColor(bucket: ContextBreakdownBucket): string {
  if (bucket.color) return bucket.color;
  const meta = CONTEXT_BUCKET_META[bucket.id as keyof typeof CONTEXT_BUCKET_META];
  return meta?.color || "var(--muted)";
}

function bucketLabel(bucket: ContextBreakdownBucket): string {
  if (bucket.label) return bucket.label;
  const meta = CONTEXT_BUCKET_META[bucket.id as keyof typeof CONTEXT_BUCKET_META];
  return meta?.label || String(bucket.id);
}

function SourceBadge({ source }: { source: ContextBreakdownSource }) {
  return (
    <span
      className={`context-breakdown-source is-${source}`}
      data-source={source}
      title={SOURCE_DESCRIPTIONS[source]}
    >
      {SOURCE_LABELS[source] || source}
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
  const percentText = breakdown ? formatPercent(breakdown.usedPercent, 1) : "—";
  const usedText = breakdown ? formatTokenCount(breakdown.usedTokens) : "—";
  const windowText = breakdown ? formatTokenCount(breakdown.contextWindow) : "—";
  const updated = formatUpdatedAt(breakdown?.generatedAt);
  return (
    <header className="context-breakdown-hero">
      <div className="context-breakdown-hero-main">
        <div className="context-breakdown-eyebrow">
          <span>Context breakdown</span>
          {breakdown ? <SourceBadge source={breakdown.source} /> : loading ? <span className="context-breakdown-source is-loading">Loading</span> : null}
        </div>
        <div className="context-breakdown-percent-row">
          <span className="context-breakdown-percent">{percentText}</span>
          <span className="context-breakdown-percent-label">
            of {windowText} token window
          </span>
        </div>
        <div className="context-breakdown-tokens">
          <span>
            <strong>{usedText}</strong> / {windowText} tokens
          </span>
          {breakdown?.messagesCount != null && (
            <span className="context-breakdown-token-meta">
              · {breakdown.messagesCount} message{breakdown.messagesCount === 1 ? "" : "s"}
            </span>
          )}
          {updated && <span className="context-breakdown-token-meta">· Updated {updated}</span>}
        </div>
      </div>
      <div className="context-breakdown-actions">
        <button
          type="button"
          className="btn btn-ghost btn-small context-breakdown-refresh"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh context breakdown"
          title="Refresh context breakdown"
        >
          {loading ? <Spinner size={13} /> : <IconRefresh size={14} />}
          <span>Refresh</span>
        </button>
        <button
          type="button"
          className="icon-btn context-breakdown-close"
          onClick={onClose}
          aria-label="Close context breakdown"
          title="Close (Esc)"
        >
          <IconX size={16} />
        </button>
      </div>
    </header>
  );
}

function CompositionBar({ breakdown }: { breakdown: ContextBreakdownResult }) {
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

  return (
    <section className="context-breakdown-bar-card" aria-label="Context window composition">
      <div className="context-breakdown-bar-head">
        <span className="context-breakdown-bar-title">Window composition</span>
        <span className="context-breakdown-bar-summary">
          {formatTokenCount(breakdown.usedTokens)} used · {formatTokenCount(breakdown.freeTokens)} free
          {breakdown.autocompactBuffer > 0 ? ` · ${formatTokenCount(breakdown.autocompactBuffer)} buffer` : ""}
        </span>
      </div>
      <div
        className="context-breakdown-bar"
        role="img"
        aria-label={`Context breakdown: ${formatTokenCount(breakdown.usedTokens)} of ${formatTokenCount(window)} tokens used (${formatPercent(breakdown.usedPercent, 1)}). Free ${formatTokenCount(breakdown.freeTokens)} tokens; auto-compact buffer ${formatTokenCount(breakdown.autocompactBuffer)} tokens.`}
      >
        <div
          className="context-breakdown-bar-free"
          style={{ left: `${usedWidth}%`, width: `${freeWidth}%` }}
          title={`Free space: ${formatTokenCount(breakdown.freeTokens)} tokens (${formatPercent(freePercent, 1)})`}
        />
        {breakdown.autocompactBuffer > 0 && (
          <div
            className="context-breakdown-bar-buffer"
            style={{ left: `${limitPct}%`, width: `${bufferWidth}%` }}
            title={`Auto-compact buffer: ${formatTokenCount(breakdown.autocompactBuffer)} tokens (${formatPercent(bufferPercent, 1)}) · compaction triggers at ${formatTokenCount(breakdown.compactionLimit ?? window)} tokens`}
          >
            {bufferWidth >= 11 && <span className="context-breakdown-bar-buffer-label">Buffer</span>}
          </div>
        )}
        {breakdown.autocompactBuffer > 0 && (
          <div
            className="context-breakdown-bar-threshold"
            style={{ left: `${limitPct}%` }}
            title={`Auto-compaction threshold: ${formatTokenCount(breakdown.compactionLimit ?? Math.max(0, window - breakdown.autocompactBuffer))} tokens`}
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
                title={`${bucketLabel(bucket)}: ${formatTokenCount(bucket.tokens)} tokens (${formatPercent(bucket.percent, 1)})`}
              />
            );
          })}
        </div>
      </div>
      <div className="context-breakdown-bar-scale" aria-hidden="true">
        <span>0</span>
        <span>{formatTokenCount(window)} tokens</span>
      </div>
      <div className="context-breakdown-legend">
        {positiveBuckets.map((bucket) => (
          <div key={bucket.id} className="context-breakdown-legend-item" data-bucket={bucket.id}>
            <span className="context-breakdown-legend-dot" style={{ background: bucketColor(bucket) }} />
            <span className="context-breakdown-legend-label">{bucketLabel(bucket)}</span>
            <span className="context-breakdown-legend-value">{formatTokenCount(bucket.tokens)}</span>
            <span className="context-breakdown-legend-percent">{formatPercent(bucket.percent, 1)}</span>
          </div>
        ))}
        <div className="context-breakdown-legend-item is-free" data-bucket="free">
          <span className="context-breakdown-legend-dot is-free" />
          <span className="context-breakdown-legend-label">Free space</span>
          <span className="context-breakdown-legend-value">{formatTokenCount(breakdown.freeTokens)}</span>
          <span className="context-breakdown-legend-percent">{formatPercent(freePercent, 1)}</span>
        </div>
        {breakdown.autocompactBuffer > 0 && (
          <div className="context-breakdown-legend-item is-buffer" data-bucket="autocompact_buffer">
            <span className="context-breakdown-legend-dot is-buffer" />
            <span className="context-breakdown-legend-label">Auto-compact buffer</span>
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
  const color = bucketColor(bucket);
  const label = bucketLabel(bucket);
  const barWidth = bucket.tokens > 0 && maxBucketTokens > 0 ? Math.max(1.5, (bucket.tokens / maxBucketTokens) * 100) : 0;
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
              <span className="context-breakdown-badge is-estimated" title="Estimated from session content and reconciled to Pi usage">
                Estimated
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
      <div className="context-breakdown-bucket-bar" aria-hidden="true">
        <span style={{ width: `${barWidth}%`, background: color }} />
      </div>
      {items.length > 0 && (
        <>
          <button
            type="button"
            className="context-breakdown-bucket-toggle"
            aria-expanded={expanded}
            aria-controls={itemsId}
            onClick={onToggle}
            title={expanded ? `Hide ${label} details` : `Show ${label} details`}
          >
            {expanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
            <span>
              {items.length} item{items.length === 1 ? "" : "s"}
            </span>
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
          <span className="context-breakdown-error-text">{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-small context-breakdown-retry"
            onClick={() => void refreshContextBreakdown()}
            disabled={loading}
          >
            {loading ? <Spinner size={12} /> : <IconRefresh size={13} />}
            Retry
          </button>
        </div>
      )}

      {loading && !breakdown ? (
        <div className="context-breakdown-loading" role="status" aria-live="polite">
          <Spinner size={22} />
          <div className="context-breakdown-loading-title">Analyzing context window…</div>
          <div className="context-breakdown-loading-copy">Reading the active session branch, context snapshots and Pi usage.</div>
        </div>
      ) : !breakdown ? (
        <div className="context-breakdown-empty">
          <IconDatabase size={24} />
          <div className="context-breakdown-empty-title">No context data yet</div>
          <div className="context-breakdown-empty-copy">Open a chat or refresh to calculate the breakdown.</div>
          <button
            type="button"
            className="btn btn-ghost btn-small context-breakdown-refresh"
            onClick={() => void refreshContextBreakdown()}
            disabled={loading}
          >
            <IconRefresh size={13} />
            Refresh
          </button>
        </div>
      ) : contextWindow <= 0 ? (
        <div className="context-breakdown-empty">
          <IconDatabase size={24} />
          <div className="context-breakdown-empty-title">Context window unavailable</div>
          <div className="context-breakdown-empty-copy">Choose a model with a known context window to see the detailed breakdown.</div>
          <button
            type="button"
            className="btn btn-ghost btn-small context-breakdown-refresh"
            onClick={() => void refreshContextBreakdown()}
            disabled={loading}
          >
            <IconRefresh size={13} />
            Refresh
          </button>
        </div>
      ) : (
        <>
          <CompositionBar breakdown={breakdown} />

          {highUsage && (
            <div className={`context-breakdown-hint ${atThreshold ? "is-threshold" : ""}`} role="note">
              <IconAlertTriangle size={16} />
              <div className="context-breakdown-hint-text">
                <strong>{atThreshold ? "Auto-compact threshold reached." : "Context is filling up."}</strong>{" "}
                {atThreshold
                  ? "Compaction will summarize earlier turns; you can also compact now or start a new chat."
                  : "Compact earlier turns or start a new chat to keep responses accurate."}
              </div>
              <div className="context-breakdown-hint-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-small context-breakdown-compact"
                  onClick={() => void compactSession()}
                  disabled={!canCompact}
                  title={canCompact ? "Summarize earlier turns" : compacting ? "Compaction is already running" : "Compaction is unavailable while Pi is busy"}
                >
                  {compacting ? <Spinner size={13} /> : <IconSparkles size={13} />}
                  {compacting ? "Compacting…" : "Compact now"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small context-breakdown-new-chat"
                  onClick={() => void newChat()}
                  disabled={compacting}
                  title="Start a new chat in this workspace"
                >
                  <IconPlus size={13} />
                  New chat
                </button>
              </div>
            </div>
          )}

          <section className="context-breakdown-buckets" aria-label="Context buckets">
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

          <section className="context-breakdown-space" aria-label="Reserved space">
            <div className="context-breakdown-card context-breakdown-free" data-card="free">
              <div className="context-breakdown-card-label">Free space</div>
              <div className="context-breakdown-card-value">
                {formatTokenCount(freeTokens)} <span>tokens</span>
              </div>
              <div className="context-breakdown-card-meta">{formatPercent(contextWindow > 0 ? (freeTokens / contextWindow) * 100 : 0, 1)} of window</div>
              <div className="context-breakdown-card-note">
                {!autoCompactOn
                  ? "Auto-compaction is off — the full remaining window is usable."
                  : freeTokens > 0
                    ? `Usable before auto-compaction triggers at ${formatTokenCount(limit)} tokens.`
                    : "Auto-compaction threshold reached."}
              </div>
            </div>
            <div className="context-breakdown-card context-breakdown-buffer" data-card="buffer">
              <div className="context-breakdown-card-label">Auto-compact buffer</div>
              <div className="context-breakdown-card-value">
                {formatTokenCount(bufferTokens)} <span>tokens</span>
              </div>
              <div className="context-breakdown-card-meta">
                {formatPercent(contextWindow > 0 ? (bufferTokens / contextWindow) * 100 : 0, 1)} of window · Reserved before compaction
              </div>
              <div className="context-breakdown-card-note">
                {!autoCompactOn
                  ? "Auto-compaction is off — no reserve is held."
                  : bufferTokens > 0
                    ? `Compaction triggers when used tokens exceed ${formatTokenCount(limit)}.`
                    : "No compaction reserve configured."}
              </div>
            </div>
          </section>

          {(topTools.length > 0 || largestMessages.length > 0) && (
            <section className="context-breakdown-details" aria-label="Session activity">
              {topTools.length > 0 && (
                <div className="context-breakdown-detail-card context-breakdown-top-tools">
                  <div className="context-breakdown-detail-title">Top tools</div>
                  <ul className="context-breakdown-detail-list">
                    {topTools.map((tool) => (
                      <li key={tool.name} className="context-breakdown-detail-row">
                        <span className="context-breakdown-detail-name" title={tool.name}>
                          {tool.name}
                        </span>
                        <span className="context-breakdown-detail-meta">
                          {tool.calls} call{tool.calls === 1 ? "" : "s"}
                        </span>
                        <span className="context-breakdown-detail-tokens">{formatTokenCount(tool.tokens)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {largestMessages.length > 0 && (
                <div className="context-breakdown-detail-card context-breakdown-largest">
                  <div className="context-breakdown-detail-title">Largest context items</div>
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
            Percentages are relative to the {formatTokenCount(contextWindow)} token window and rounded to 0.1%; bar widths use exact
            token ratios. Free space excludes the auto-compact buffer.{" "}
            {breakdown.source === "mixed"
              ? "Buckets are estimated from the active session and reconciled to Pi's reported usage."
              : breakdown.source === "estimated"
                ? "No provider usage is available yet; all figures are estimates."
                : "Total usage comes from Pi."}
          </div>
        </>
      )}
    </div>
  );
}

export default ContextBreakdown;

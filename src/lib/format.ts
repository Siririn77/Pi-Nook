import { getI18nMeta } from "./i18n";

/** Active BCP 47 locale tag for Intl formatting; safe outside the DOM. */
function activeLocale(): string {
  try {
    return getI18nMeta().locale || "en";
  } catch {
    return "en";
  }
}

function formatDateTime(date: Date, options: Intl.DateTimeFormatOptions): string {
  const locale = activeLocale();
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    try {
      return new Intl.DateTimeFormat("en", options).format(date);
    } catch {
      return date.toISOString();
    }
  }
}

function formatNumberWithOptions(value: number, options?: Intl.NumberFormatOptions): string {
  const locale = activeLocale();
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    try {
      return new Intl.NumberFormat("en", options).format(value);
    } catch {
      return String(value);
    }
  }
}

export function formatTime(iso: string | number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return formatDateTime(date, { hour: "2-digit", minute: "2-digit" });
  const sameYear = date.getFullYear() === now.getFullYear();
  return formatDateTime(date, sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

/** Locale-aware clock with seconds (for timelines and diagnostics). */
export function formatClockTime(iso: string | number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatDateTime(date, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Locale-aware full date + time (for audit trails and metadata). */
export function formatDateTimeFull(iso: string | number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatDateTime(date, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function dayGroup(iso: string): "Today" | "Yesterday" | "Earlier" {
  const date = new Date(iso);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const t = date.getTime();
  if (t >= startToday) return "Today";
  if (t >= startYesterday) return "Yesterday";
  return "Earlier";
}

export function basenameOf(p: string): string {
  if (!p) return "workspace";
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || "/";
}

export function homeShorten(p: string, home = "/home/siririn"): string {
  if (!p) return "";
  if (p === home) return "~";
  if (p.startsWith(`${home}/`)) return `~/${p.slice(home.length + 1)}`;
  return p;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(ms?: number): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const min = Math.floor(ms / 60_000);
  const sec = Math.round((ms % 60_000) / 1000);
  return `${min}m ${sec}s`;
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1_000_000) {
    return `${formatNumberWithOptions(n / 1_000_000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
  }
  if (n >= 10_000) {
    return `${formatNumberWithOptions(n / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}k`;
  }
  return formatNumberWithOptions(n);
}

export function formatCost(n?: number): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function cleanLabel(name: string): string {
  return name
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/^Ask User Question$/, "Ask user")
    .replace(/^Ollama Web Search$/, "Web search")
    .replace(/^Ollama Web Fetch$/, "Web fetch");
}

import { getI18nMeta, getI18nRevision } from "./i18n";

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
const SAME_YEAR_DATE_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const FULL_DATE_OPTIONS: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
const CLOCK_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit" };
const FULL_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};
const COMPACT_NUMBER_OPTIONS: Intl.NumberFormatOptions = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

const dateTimeFormats = new Map<string, Map<Intl.DateTimeFormatOptions, Intl.DateTimeFormat | null>>();
const numberFormats = new Map<string, Map<Intl.NumberFormatOptions | undefined, Intl.NumberFormat | null>>();
let cachedLocaleRevision = -1;
let cachedLocale = "en";

/** Active BCP 47 locale tag for Intl formatting; safe outside the DOM. */
function activeLocale(): string {
  try {
    const snapshotRevision = getI18nRevision();
    if (snapshotRevision !== cachedLocaleRevision) {
      cachedLocaleRevision = snapshotRevision;
      cachedLocale = getI18nMeta().locale || "en";
    }
    return cachedLocale;
  } catch {
    return "en";
  }
}

function getDateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat | null {
  let byLocale = dateTimeFormats.get(locale);
  if (!byLocale) {
    byLocale = new Map();
    dateTimeFormats.set(locale, byLocale);
  }
  if (byLocale.has(options)) return byLocale.get(options) ?? null;
  let formatter: Intl.DateTimeFormat | null = null;
  try {
    formatter = new Intl.DateTimeFormat(locale, options);
  } catch {
    formatter = null;
  }
  byLocale.set(options, formatter);
  return formatter;
}

function getNumberFormat(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat | null {
  let byLocale = numberFormats.get(locale);
  if (!byLocale) {
    byLocale = new Map();
    numberFormats.set(locale, byLocale);
  }
  if (byLocale.has(options)) return byLocale.get(options) ?? null;
  let formatter: Intl.NumberFormat | null = null;
  try {
    formatter = new Intl.NumberFormat(locale, options);
  } catch {
    formatter = null;
  }
  byLocale.set(options, formatter);
  return formatter;
}

function formatDateTime(date: Date, options: Intl.DateTimeFormatOptions): string {
  const locale = activeLocale();
  const formatter = getDateTimeFormat(locale, options);
  if (formatter) {
    try {
      return formatter.format(date);
    } catch {
      // try the English fallback below, then ISO
    }
  }
  if (locale !== "en") {
    const fallback = getDateTimeFormat("en", options);
    if (fallback) {
      try {
        return fallback.format(date);
      } catch {
        // fall back to ISO
      }
    }
  }
  return date.toISOString();
}

function formatNumberWithOptions(value: number, options?: Intl.NumberFormatOptions): string {
  const locale = activeLocale();
  const formatter = getNumberFormat(locale, options);
  if (formatter) {
    try {
      return formatter.format(value);
    } catch {
      // try the English fallback below, then String
    }
  }
  if (locale !== "en") {
    const fallback = getNumberFormat("en", options);
    if (fallback) {
      try {
        return fallback.format(value);
      } catch {
        // fall back to String
      }
    }
  }
  return String(value);
}

export function formatTime(iso: string | number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return formatDateTime(date, TIME_OPTIONS);
  const sameYear = date.getFullYear() === now.getFullYear();
  return formatDateTime(date, sameYear ? SAME_YEAR_DATE_OPTIONS : FULL_DATE_OPTIONS);
}

/** Locale-aware clock with seconds (for timelines and diagnostics). */
export function formatClockTime(iso: string | number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatDateTime(date, CLOCK_OPTIONS);
}

/** Locale-aware full date + time (for audit trails and metadata). */
export function formatDateTimeFull(iso: string | number): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatDateTime(date, FULL_DATE_TIME_OPTIONS);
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
    return `${formatNumberWithOptions(n / 1_000_000, COMPACT_NUMBER_OPTIONS)}M`;
  }
  if (n >= 10_000) {
    return `${formatNumberWithOptions(n / 1000, COMPACT_NUMBER_OPTIONS)}k`;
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

/**
 * Shared secret-pattern and redaction helpers for Pi Nook.
 *
 * Pure TypeScript (no Node/DOM APIs) so agent extensions, the Electron main
 * process and the renderer can import the same rules. Keep all credential
 * shapes here — key names (object keys, camelCase/snake_case/kebab-case and
 * JSON-quoted forms), token prefixes and inline `key=value` / `key: value`
 * strings — so redaction and secret-pattern rejection never drift apart.
 */

/**
 * SENSITIVE key names used for object-key redaction. Matches suffixes such as
 * `apiKey`, `vaultSecret`, `privateKey`, `clientSecret`, `accessToken`,
 * `passphrase`, `credentials`, `authorization` and any `*token` key.
 */
export const SENSITIVE_KEY_RE =
  /^(?:.*(?:authorization|passphrase|password|passwd|secrets?|credentials?|api[_-]?key|private[_-]?key)|.*token)$/i;

export function isSensitiveKey(key: unknown): boolean {
  return typeof key === "string" && SENSITIVE_KEY_RE.test(key);
}

/**
 * Suffix/label pattern for inline `key: value` and `key=value` pairs.
 * Deliberately excludes plural `tokens` so numeric metadata like `maxTokens`
 * is not treated as a secret label.
 */
const KEY_LABEL =
  "[A-Za-z0-9_-]*(?:api[_-]?key|private[_-]?key|client[_-]?secret|vault[_-]?secret|secret[_-]?key|secrets?|credentials?|authorization|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|session[_-]?token|device[_-]?token|passphrase|password|passwd|token)";

/** Space-separated CLI flag names whose following value is a credential. */
const FLAG_SECRET_LABEL =
  "(?:password|passwd|token|api[_-]?key|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|session[_-]?token|device[_-]?token|private[_-]?key)";

const TOKEN_PREFIX_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/i,
  /\b(?:pk|rk)-[A-Za-z0-9_-]{8,}\b/i,
  /\bgh[pousr]_[A-Za-z0-9_]{8,}\b/i,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/i,
  /\bglpat-[A-Za-z0-9_-]{8,}\b/i,
  /\b(?:AKIA|ASIA)[0-9A-Z_]{8,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/,
];

/**
 * Non-global detection patterns for rejecting secret-like metadata
 * (vault descriptions, access labels/notes, backup validation, etc.).
 */
export const SECRET_DETECTION_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  ...TOKEN_PREFIX_PATTERNS,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}\b/i,
  new RegExp(
    `(?:^|[^A-Za-z0-9_-])${KEY_LABEL}\\s*(?:\\\\*["'])?\\s*[:=]\\s*(?:\\\\*["'])?\\s*[^\\s"',;}]{6,}`,
    "i",
  ),
  // CLI flags: --password value, --token=value, --api-key value.
  new RegExp(
    `(?:^|\\s)--?${FLAG_SECRET_LABEL}\\s*(?:=\\s*|\\s+)(?:\\\\*["'])?[^\\s"',;}]{1,}`,
    "i",
  ),
  /\/\/[^/\s:@]+:[^/\s@]+@/,
];

export function containsSecretPattern(value: unknown): boolean {
  const text = String(value ?? "");
  if (!text) return false;
  return SECRET_DETECTION_PATTERNS.some((pattern) => pattern.test(text));
}

function redactionRules(mask: string): Array<[RegExp, string]> {
  const escapedMask = mask;
  const escapedQuotedKeyValue = new RegExp(
    String.raw`((?:\\*["'])?${KEY_LABEL}(?:\\*["'])?\s*[:=]\s*\\*["'])((?:(?:\\[\s\S])|[^"\\\r\n])*?)(\\*["'])`,
    "gi",
  );
  const quotedKeyValue = new RegExp(
    `((?:["'])?${KEY_LABEL}(?:["'])?\\s*[:=]\\s*["'])((?:[^"'\\\\\\r\\n]|\\\\.)*)(["'])`,
    "gi",
  );
  const flagKeyValue = new RegExp(
    `((?:^|[\\s(])--?${FLAG_SECRET_LABEL}(?:=\\s*|\\s+))(?:"[^"]*"|'[^']*'|[^\\s"',;}\\\\]+)`,
    "gi",
  );
  const unquotedKeyValue = new RegExp(
    `((?:\\\\?["'])?${KEY_LABEL}(?:\\\\?["'])?\\s*[:=]\\s*)([^\\s"'\\\\,;}]+)`,
    "gi",
  );
  return [
    // PEM private-key blocks (header and key material masked).
    [
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g,
      `${escapedMask}`,
    ],
    // URL userinfo credentials: https://user:pass@host -> https://••••@host
    [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, `$1${escapedMask}@`],
    // Well-known token prefixes.
    [/\b((?:sk|pk|rk)-)[A-Za-z0-9_-]{8,}\b/gi, `$1${escapedMask}`],
    [/\b(gh[pousr]_)[A-Za-z0-9_]{8,}\b/gi, `$1${escapedMask}`],
    [/\b(github_pat_)[A-Za-z0-9_]{8,}\b/gi, `$1${escapedMask}`],
    [/\b(glpat-)[A-Za-z0-9_-]{8,}\b/gi, `$1${escapedMask}`],
    [/\b(?:AKIA|ASIA)[0-9A-Z_]{8,}\b/g, `AKIA${escapedMask}`],
    [/\b(xox[baprs]-)[A-Za-z0-9-]{8,}\b/gi, `$1${escapedMask}`],
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, `jwt-${escapedMask}`],
    // Authorization schemes.
    [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1${escapedMask}`],
    [/\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi, `$1${escapedMask}`],
    // Space-separated CLI credential flags (`--password value`, `--token=value`).
    [flagKeyValue, `$1${escapedMask}`],
    // Escaped JSON-quoted pairs (for example a JSON string inside a log value).
    [escapedQuotedKeyValue, `$1${escapedMask}$3`],
    // JSON-quoted / quoted `"key": "value"` pairs (allows spaces in values).
    [quotedKeyValue, `$1${escapedMask}$3`],
    // Unquoted `key=value` / `key: value` pairs.
    [unquotedKeyValue, `$1${escapedMask}`],
  ];
}

/**
 * Redact secret-like strings using the shared rules. `mask` controls the
 * module's expected replacement style (`[redacted]`, `***`, `••••`).
 */
export function redactSecretText(value: unknown, mask = "[redacted]"): string {
  let text = String(value ?? "");
  if (!text) return text;
  for (const [pattern, replacement] of redactionRules(mask)) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

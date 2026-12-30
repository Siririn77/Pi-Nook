export interface CommandDefinition {
  id: string;
  label: string;
  keywords?: string[];
  shortcut?: string;
  group?: string;
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let index = 0;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) index += 1;
  }
  return index === needle.length;
}

/** Lightweight matcher used by the palette and reused by the v0.3 Command Deck. */
export function matchesCommandQuery(query: string, fields: string[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const haystack = fields.join(" ").toLowerCase();
  return tokens.every((token) => haystack.includes(token) || isSubsequence(token, haystack));
}

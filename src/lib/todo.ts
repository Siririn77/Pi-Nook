/** True when a todo title already carries its own step number ("1.", "0.1:", "#3"). */
export function hasTaskNumberPrefix(title: string): boolean {
  return /^\s*(?:#\d+\b|\d+(?:\.\d+)*[.):](?:\s|$))/.test(String(title || ""));
}

export interface ParsedFileDiff {
  file: string;
  diff: string;
  additions: number;
  deletions: number;
  binary: boolean;
  isNew: boolean;
  isDeleted: boolean;
}

function cleanDiffPath(raw: string): string {
  let value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  if (value.startsWith("a/") || value.startsWith("b/")) value = value.slice(2);
  return value;
}

/**
 * Split a unified diff into per-file sections for the Review 2.0 diff viewer.
 * Handles git-style `diff --git` sections as well as untracked `--no-index`
 * chunks. Never throws; unknown input becomes a single virtual file.
 */
export function parseFileDiffs(diff: string): ParsedFileDiff[] {
  const text = String(diff || "");
  if (!text.trim()) return [];
  const lines = text.split("\n");
  const sections: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (current && current.length > 0) sections.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    } else {
      current = [line];
    }
  }
  if (current && current.length > 0) sections.push(current);
  const out: ParsedFileDiff[] = [];
  for (const sectionLines of sections) {
    if (!sectionLines.join("\n").trim()) continue;
    const section = sectionLines.join("\n");
    let file = "";
    for (const line of sectionLines) {
      if (line.startsWith("diff --git ")) {
        const rest = line.slice("diff --git ".length).trim();
        const marker = rest.lastIndexOf(" b/");
        if (marker > 0) {
          file = cleanDiffPath(rest.slice(0, marker));
        } else {
          const match = rest.match(/^"?a\/(.+?)"?(?:\s+"?b\/.*"?)?$/);
          if (match?.[1]) file = cleanDiffPath(match[1]);
        }
        if (file) break;
      }
      if (line.startsWith("+++ ")) {
        const value = cleanDiffPath(line.slice(4));
        if (value && value !== "/dev/null") {
          file = value;
          break;
        }
      }
      if (line.startsWith("--- ")) {
        const value = cleanDiffPath(line.slice(4));
        if (value && value !== "/dev/null") {
          file = value;
          break;
        }
      }
    }
    // Prefer explicit +++/--- over a potentially ambiguous diff --git header.
    for (const line of sectionLines) {
      if (line.startsWith("+++ ")) {
        const value = cleanDiffPath(line.slice(4));
        if (value && value !== "/dev/null") {
          file = value;
          break;
        }
      }
    }
    if (!file) file = `changes-${out.length + 1}.txt`;
    let additions = 0;
    let deletions = 0;
    let binary = false;
    let isNew = false;
    let isDeleted = false;
    for (const line of sectionLines) {
      if (line.startsWith("+++ ")) {
        if (cleanDiffPath(line.slice(4)) === "/dev/null") isDeleted = true;
      } else if (line.startsWith("--- ")) {
        if (cleanDiffPath(line.slice(4)) === "/dev/null") isNew = true;
      } else if (line.startsWith("new file mode")) {
        isNew = true;
      } else if (line.startsWith("deleted file mode")) {
        isDeleted = true;
      } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
        binary = true;
      } else if (line.startsWith("+") && !line.startsWith("+++")) {
        additions += 1;
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        deletions += 1;
      }
    }
    out.push({ file, diff: section, additions, deletions, binary, isNew, isDeleted });
  }
  return out;
}

export function parseFileDiffsByPath(diff: string): Record<string, ParsedFileDiff> {
  const result: Record<string, ParsedFileDiff> = {};
  for (const item of parseFileDiffs(diff)) {
    result[item.file] = item;
  }
  return result;
}

#!/usr/bin/env node
/**
 * Print the CHANGELOG.md section for a release version as Markdown.
 *
 * Usage:
 *   node scripts/release-notes.mjs 0.5.0
 *   node scripts/release-notes.mjs v0.5.0
 *   node scripts/release-notes.mjs            # uses package.json version
 *
 * No dependencies. Always writes Markdown to stdout and exits 0; when the
 * changelog section is missing, a short fallback note pointing at CHANGELOG.md
 * is printed instead.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

function normalizeVersion(raw) {
  const value = String(raw ?? "").trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value) ? value : "";
}

function packageVersion() {
  try {
    return normalizeVersion(JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")).version);
  } catch {
    return "";
  }
}

function extractSection(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(`^##\\s+v?${escaped}(?=$|\\s)[^\\n]*$`, "m");
  const match = heading.exec(changelog);
  if (!match || match.index === undefined) return "";
  const start = match.index;
  const afterHeading = start + match[0].length;
  const next = /^##\s+/m.exec(changelog.slice(afterHeading));
  const end = next ? afterHeading + next.index : changelog.length;
  return changelog.slice(start, end).trim();
}

function fallbackNotes(version) {
  const label = version ? `v${version}` : "this release";
  return [
    `## Pi Nook ${label}`,
    "",
    `Release notes for ${label} are maintained in [CHANGELOG.md](https://github.com/Siririn77/Pi-Nook/blob/main/CHANGELOG.md).`,
    "",
    "Desktop builds for Linux, Windows and macOS are attached to this release. Verify every download against `SHA256SUMS.txt`.",
    "Unsigned builds may show OS warnings — see [docs/release-ops.md](https://github.com/Siririn77/Pi-Nook/blob/main/docs/release-ops.md) for signing and notarization notes.",
    "",
  ].join("\n");
}

const requested = normalizeVersion(process.argv[2]);
const version = requested || packageVersion();

let notes = "";
if (version) {
  try {
    const changelog = readFileSync(join(rootDir, "CHANGELOG.md"), "utf8");
    notes = extractSection(changelog, version);
  } catch {
    notes = "";
  }
}

process.stdout.write(`${notes || fallbackNotes(version)}\n`);
process.exit(0);

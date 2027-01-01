import type { BackupImportOptions, BackupNonSecretSectionId, BackupPreview, BackupSectionId } from "../types";

export const BACKUP_IMPORT_NON_SECRET_SECTIONS: BackupNonSecretSectionId[] = [
  "preferences",
  "themes",
  "locales",
  "inbox",
  "routines",
  "router",
  "focus",
  "ide-comments",
  "plugins",
];

/** Renderer-side mirror of the backend path-shape guard (absolute POSIX, Windows drive or UNC, no parent segments/NUL, bounded length). */
export function isAbsoluteBackupPath(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const raw = value.trim();
  if (!raw || raw.length > 1024 || raw.includes("\0")) return false;
  if (raw.split(/[\\/]+/).includes("..")) return false;
  const isPosix = raw.startsWith("/");
  const isDrive = /^[A-Za-z]:[\\/]/.test(raw);
  const isUnc = /^\\\\[^\\/]+[\\/][^\\/]+/.test(raw);
  if (!isPosix && !isDrive && !isUnc) return false;
  if (raw === "/") return false;
  if (/^[A-Za-z]:[\\/]+$/.test(raw)) return false;
  return true;
}

export interface BackupPreviewInputBinding {
  filePath: string;
  passphrase: string;
}

/** True only when the preview was produced for the exact current path/passphrase inputs. */
export function backupPreviewMatchesInputs(
  binding: BackupPreviewInputBinding | null | undefined,
  filePath: string,
  passphrase: string,
): boolean {
  if (!binding) return false;
  return binding.filePath.trim() === filePath.trim() && binding.passphrase === passphrase;
}

/**
 * Resolve the backup import selection sent over IPC. Secret sections are only
 * included when the user explicitly confirms overwrite, the vault is
 * available, and the preview actually contains that section. In particular
 * `access-vault` is selected alongside `vault` whenever the backup carries
 * SSH/FTP profiles; a backup without `access-vault` never forces that import.
 */
export function selectBackupImportSections(
  selectedSections: Record<BackupNonSecretSectionId, boolean>,
  preview: BackupPreview | null | undefined,
  options: { overwriteSecrets: boolean; vaultAvailable: boolean },
): Pick<BackupImportOptions, "sections" | "overwriteSecrets"> {
  const sections: BackupSectionId[] = BACKUP_IMPORT_NON_SECRET_SECTIONS.filter((id) => Boolean(selectedSections[id]));
  if (!preview || !preview.includeSecrets || !options.overwriteSecrets || !options.vaultAvailable) {
    return { sections, overwriteSecrets: false };
  }
  const present = new Set((preview.sections || []).map((section) => section.id));
  const secrets: BackupSectionId[] = [];
  if (present.has("vault")) secrets.push("vault");
  if (present.has("access-vault")) secrets.push("access-vault");
  if (secrets.length === 0) return { sections, overwriteSecrets: false };
  sections.push(...secrets);
  return { sections, overwriteSecrets: true };
}

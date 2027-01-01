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

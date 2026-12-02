// 0.37 (user, 2026-12-02): "add a changelog under the version after each update in the app".
// The release notes in release-notes/vX.Y.Z.md (the same text as the GitHub release page) are built
// into the app, shown under the version in Settings → Updates, and once after each update.
// Parsing is plain so it is tested without Vite (see changelogNotes.ts for the bundled files).

export interface ChangelogEntry { version: string; text: string }

/** "0.36.0" vs "0.9.5": newer first. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number(x) || 0), pb = b.split(/[.-]/).map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
  return 0;
}

/** Files named like ".../release-notes/v0.36.0.md" → entries, newest first. */
export function changelogFrom(files: Record<string, string>): ChangelogEntry[] {
  return Object.entries(files)
    .map(([path, text]) => ({ version: /v?(\d+\.\d+\.\d+(?:-[\w.]+)?)\.md$/.exec(path)?.[1] ?? '', text: String(text).trim() }))
    .filter((e) => e.version && e.text)
    .sort((a, b) => compareVersions(a.version, b.version));
}

/**
 * What to show once after an update: every version newer than the one last opened, up to the one
 * running now. Nothing on a first install (no last version) or when nothing changed.
 */
export function unseen(log: ChangelogEntry[], current: string | null, lastSeen: string | null): ChangelogEntry[] {
  if (!current || !lastSeen || lastSeen === current) return [];
  return log.filter((e) => compareVersions(e.version, lastSeen) < 0 && compareVersions(e.version, current) >= 0).slice(0, 5);
}

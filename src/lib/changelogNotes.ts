// The release notes, built into the app by Vite at build time.
import { changelogFrom } from './changelog';

const files = import.meta.glob('../../release-notes/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
export const CHANGELOG = changelogFrom(files);

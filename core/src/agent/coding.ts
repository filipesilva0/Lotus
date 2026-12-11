// 0.48 Work's coding mode. When a piece of Work has a code project attached (or the request is about
// code and a folder is attached), the run works like a coding agent instead of an office assistant:
//   - it works in the project folder (relative paths start there), not in Work's artifacts folder
//   - a short list of coding tools instead of ~50 (no video, avatars, tasks, helpers…), so small models
//     pick the right tool and the tool list doesn't eat the context window
//   - a prompt about reading, changing and checking code, with a map of the project's files
//   - long turns (a whole file fits in one write) and up to 80 steps
//   - files.write replaces by default, and files can be deleted and renamed
//   - Lotus checks once that a file really changed before it accepts "done"

import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { SKIP_DIRS } from '../tools/files';

/** The tools a coding run gets (others are left out even when on for Work). */
export const CODING_TOOLS = new Set([
  'files.list', 'files.read', 'files.search', 'files.write', 'files.edit', 'files.delete', 'files.move',
  'code.run', 'plan.set', 'plan.check', 'ask.user', 'git.status', 'web.search', 'web.read',
]);
/** Tools only coding runs get (Chat and the rest of Work keep their tool lists as they were). */
export const CODING_ONLY = new Set(['files.delete', 'files.move']);
/** Steps a coding run may take (Work's other jobs: 24). */
export const CODING_MAX_TURNS = 80;

/** Files that say "this folder is a software project". */
const MARKERS = ['package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'CMakeLists.txt', 'Makefile', 'composer.json', 'Gemfile', 'tsconfig.json', 'deno.json', '.git'];
export const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.html', '.htm', '.css', '.scss', '.vue', '.svelte', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cc', '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.dart', '.lua', '.sh', '.ps1', '.sql']);
const DOC_EXT = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf', '.epub', '.odt', '.txt', '.md', '.jpg', '.jpeg', '.png', '.mp4', '.mov', '.mp3', '.wav']);

/** Requests about code, for a folder that holds a few code files among documents. */
export const CODE_WORDS = /\b(code|coding|bug|bugs|fix|function|method|class|script|app|website|web ?page|game|tests?|unit ?tests?|compile|build|refactor|api|module|import|python|javascript|typescript|node|npm|html|css|react|endpoint|crash(es)?|error|exception|feature|cli)\b/i;

/** Counts code and document files in the top levels of a folder (quick: at most 400 entries). */
function census(dir: string): { code: number; docs: number; marker: boolean } {
  let code = 0, docs = 0, seen = 0, marker = false;
  const visit = (d: string, level: number) => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (++seen > 400) return;
      if (level === 0 && MARKERS.includes(n)) marker = true;
      const full = join(d, n);
      let st; try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (level < 2 && !SKIP_DIRS.has(n.toLowerCase()) && !n.startsWith('.')) visit(full, level + 1); continue; }
      const e = extname(n).toLowerCase();
      if (CODE_EXT.has(e)) code++; else if (DOC_EXT.has(e)) docs++;
    }
  };
  visit(dir, 0);
  return { code, docs, marker };
}

/** Is this folder a software project (a project file, or more code than documents)? */
export function looksLikeCode(dir: string): boolean {
  const c = census(dir);
  return c.marker || (c.code > 0 && c.code >= c.docs);
}

/**
 * The project folder a Work run codes in, or null for Work's usual jobs. `force` true/false is the
 * user's choice; otherwise Lotus decides: a folder that is a code project, or a folder with some code
 * in it and a request about code.
 */
export function codingFolder(o: { workId?: string; folders?: string[]; allowed: string[]; studio: string; said: string; force?: boolean }): string | null {
  if (!o.workId || o.force === false) return null;
  const studio = resolve(o.studio);
  const attached = (o.folders ?? []).map((f) => resolve(String(f))).find((f) => o.allowed.includes(f) && f !== studio);
  if (!attached) return null;
  if (o.force === true) return attached;
  const c = census(attached);
  if (c.marker || (c.code > 0 && c.code >= c.docs)) return attached;
  return c.code > 0 && CODE_WORDS.test(o.said) ? attached : null;
}

/** A map of the project's files (paths and sizes), so the model knows where things are before it reads. */
export function projectOutline(dir: string, max = 120): string {
  const lines: string[] = [];
  let more = 0;
  const visit = (d: string, level: number) => {
    let names: string[];
    try { names = readdirSync(d).sort((a, b) => a.localeCompare(b)); } catch { return; }
    const dirs: string[] = [];
    for (const n of names) {
      if (n.startsWith('.') && n !== '.env.example') continue;
      const full = join(d, n);
      let st; try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (!SKIP_DIRS.has(n.toLowerCase())) dirs.push(full); continue; }
      if (lines.length >= max) { more++; continue; }
      lines.push(`${relative(dir, full).split(sep).join('/')} (${st.size < 1024 ? `${st.size} B` : `${Math.round(st.size / 1024)} KB`})`);
    }
    for (const f of dirs) if (level < 4) visit(f, level + 1); else more++;
  };
  visit(dir, 0);
  if (!lines.length) return '(the folder is empty)';
  return lines.join('\n') + (more ? `\n… and ${more} more` : '');
}

/** The coding prompt, added to the user's own system prompt instead of Work's office one. */
export function codingPrompt(folder: string): string {
  const git = existsSync(join(folder, '.git')) ? ' It is a git repository (git.status shows what changed).' : '';
  return `\n\nYou are Lotus's coding agent, working in the user's project folder: ${folder}.${git}
Relative paths start in that folder. You change the real files there: the user expects working code, not advice.
How to work:
- Look first: find the files that matter (the file list below, files.search for names and text), then read them with files.read before you change them.
- Make the change in the project's files. Change part of a file with files.edit (copy the old text exactly). Write a new file, or rewrite a whole file, with files.write (the whole content, never "…rest unchanged"). Rename or move with files.move and delete with files.delete; then fix every import, link and test that used the old name.
- Keep the project's style, language and structure. Change only what the request needs, and keep everything that already worked working.
- Check your work: read the changed parts back, and run small checks with code.run when it helps (it runs in its own empty folder: pass project files in inputs).
- For a job of several steps, call plan.set first and tick the steps off with plan.check.
- If something is truly the user's choice, use ask.user; otherwise decide sensibly yourself and finish the job.
- Never paste whole files into your answer. Finish with a short summary: which files you changed and what to try.
Files in the project:
${projectOutline(folder)}`;
}

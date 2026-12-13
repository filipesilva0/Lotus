// 0.48 Work's coding mode. When a piece of Work has a code project attached (or the request is about
// code and a folder is attached), the run works like a coding agent instead of an office assistant:
//   - it works in the project folder (relative paths start there), not in Work's artifacts folder
//   - a short list of coding tools instead of ~50 (no video, avatars, tasks, helpers…), so small models
//     pick the right tool and the tool list doesn't eat the context window
//   - a prompt about reading, changing and checking code, with a map of the project's files (0.49: and
//     the names they define) and the project's own notes (LOTUS.md, AGENTS.md…)
//   - long turns (a whole file fits in one write) and up to 80 steps
//   - files.write replaces by default, and files can be deleted and renamed
//   - Lotus checks once that a file really changed before it accepts "done"

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { SKIP_DIRS } from '../tools/files';

/** The tools a coding run gets (others are left out even when on for Work). */
export const CODING_TOOLS = new Set([
  'files.list', 'files.read', 'files.search', 'files.write', 'files.edit', 'files.delete', 'files.move',
  'code.run', 'project.run', 'plan.set', 'plan.check', 'ask.user', 'git.status', 'web.search', 'web.read',
]);
/** Tools only coding runs get (Chat and the rest of Work keep their tool lists as they were). */
export const CODING_ONLY = new Set(['files.delete', 'files.move', 'project.run']);
/** Steps a coding run may take (Work's other jobs: 24). */
export const CODING_MAX_TURNS = 80;

/** Files that say "this folder is a software project". */
const MARKERS = ['package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'CMakeLists.txt', 'Makefile', 'composer.json', 'Gemfile', 'tsconfig.json', 'deno.json', '.git'];
export const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.html', '.htm', '.css', '.scss', '.vue', '.svelte', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cc', '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.dart', '.lua', '.sh', '.ps1', '.sql']);
const DOC_EXT = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf', '.epub', '.odt', '.txt', '.md', '.jpg', '.jpeg', '.png', '.mp4', '.mov', '.mp3', '.wav']);

/** Requests about code, for a folder that holds a few code files among documents. */
export const CODE_WORDS = /\b(code|coding|bug|bugs|fix|function|method|class|script|app|website|web ?page|game|tests?|unit ?tests?|compile|build|refactor|api|module|import|python|javascript|typescript|node|npm|html|css|react|endpoint|crash(es)?|error|exception|feature|cli)\b/i;

/** Requests to build something new in code ("make a snake game", "create a sign-up page in this folder"). */
export const NEW_APP_WORDS = /\b(make|build|create|write|code|program|develop|start)\b[^.?!]{0,80}\b(app|game|website|site|web ?page|page|html|script|program|cli|api|server|tool|extension|bot)\b/i;
/** A request to build something, or to write a named code file ("Write stats.py, a script I run as…"). */
export function newCode(said: string): boolean {
  if (NEW_APP_WORDS.test(said)) return true;
  if (!/\b(make|build|create|write|code|program|develop|start|add)\b/i.test(said)) return false;
  return [...said.matchAll(/\b[\w-]+(\.[a-z0-9]{1,5})\b/gi)].some((m) => CODE_EXT.has(m[1].toLowerCase()));
}
const OFFICE_EXT = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf', '.epub', '.odt']);

/** Counts code and document files in the top levels of a folder (quick: at most 400 entries). */
function census(dir: string): { code: number; docs: number; office: number; marker: boolean } {
  let code = 0, docs = 0, office = 0, seen = 0, marker = false;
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
      if (CODE_EXT.has(e)) code++; else if (DOC_EXT.has(e)) { docs++; if (OFFICE_EXT.has(e)) office++; }
    }
  };
  visit(dir, 0);
  return { code, docs, office, marker };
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
  // 0.49: a new app or game starts in an empty folder, or one holding only a README (the 0.49i bench: the
  // three "from scratch" jobs never got coding mode, so their files went to Work's cards, outside the project).
  if (c.code > 0) return CODE_WORDS.test(o.said) ? attached : null;
  return c.docs <= 2 && c.office === 0 && newCode(o.said) ? attached : null;
}

/** 0.49: the names a code file defines (functions, classes, exported values), for the project map. */
const SYMBOLS: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
  /^module\.exports\.([A-Za-z_$][\w$]*)\s*=/,
  /^(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s{2,8}(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^class\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/,
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^\s*(?:public|private|protected|internal)\s+(?:static\s+)?(?:[\w<>[\],\s]+\s+)?([A-Za-z_]\w*)\s*\(/,
];
const SYMBOL_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.vue', '.svelte', '.java', '.kt', '.cs', '.go', '.rs', '.php', '.rb', '.swift', '.dart']);
const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'function']);

export function symbolsIn(text: string, max = 10): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 300) continue;
    for (const rx of SYMBOLS) {
      const m = rx.exec(line);
      if (m && !NOT_NAMES.has(m[1]) && !out.includes(m[1])) { out.push(m[1]); break; }
    }
    if (out.length > max) break;
  }
  return out.length > max ? [...out.slice(0, max), '…'] : out;
}

/**
 * A map of the project's files (paths and sizes, and for code files the functions and classes they
 * define), so the model knows where things are before it reads. `max` files; the names stop at about
 * `budget` characters so a big project doesn't fill a small model's context.
 */
export function projectOutline(dir: string, max = 120, budget = 5000): string {
  const lines: string[] = [];
  let more = 0, spent = 0;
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
      let line = `${relative(dir, full).split(sep).join('/')} (${st.size < 1024 ? `${st.size} B` : `${Math.round(st.size / 1024)} KB`})`;
      if (spent < budget && SYMBOL_EXT.has(extname(n).toLowerCase()) && st.size < 300_000 && !/\.min\.js$/i.test(n)) {
        let names2: string[] = [];
        try { names2 = symbolsIn(readFileSync(full, 'utf8')); } catch { /* unreadable */ }
        if (names2.length) { const add = `: ${names2.join(', ')}`; line += add; spent += add.length; }
      }
      lines.push(line);
    }
    for (const f of dirs) if (level < 4) visit(f, level + 1); else more++;
  };
  visit(dir, 0);
  if (!lines.length) return '(the folder is empty)';
  return lines.join('\n') + (more ? `\n… and ${more} more` : '');
}

/** 0.49: notes the project keeps for coding agents, read in this order (all that fit in `budget` characters). */
export const NOTE_FILES = ['LOTUS.md', 'AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md', '.cursorrules'];

/** The project's notes for coding agents (LOTUS.md, AGENTS.md…), or '' when it has none. */
export function projectNotes(dir: string, budget = 4000): string {
  const parts: string[] = [];
  let left = budget;
  const seen = new Set<string>();
  for (const name of NOTE_FILES) {
    if (left <= 200) break;
    const full = join(dir, name);
    let text: string;
    try { if (!statSync(full).isFile()) continue; text = readFileSync(full, 'utf8').replace(/\r\n/g, '\n').trim(); } catch { continue; }
    if (!text || seen.has(text)) continue; // AGENTS.md and CLAUDE.md are often the same file
    seen.add(text);
    const body = text.length > left ? `${text.slice(0, left)}\n… (cut: read ${name} for the rest)` : text;
    parts.push(`--- ${name} ---\n${body}`);
    left -= body.length;
  }
  // 0.49f bench: 01-cart-total was 0/8 because the item fields ({ name, price, qty }) were only in the
  // README. Its start goes in too (at most 1,500 characters), after the notes for agents.
  const readme = names(dir).find((n) => /^readme(\.md|\.txt|\.rst)?$/i.test(n));
  if (readme && left > 300) {
    let text = '';
    try { text = readFileSync(join(dir, readme), 'utf8').replace(/\r\n/g, '\n').trim(); } catch { /* unreadable */ }
    const cap = Math.min(1500, left);
    if (text && !seen.has(text)) parts.push(`--- ${readme} ---\n${text.length > cap ? `${text.slice(0, cap)}\n… (cut: read ${readme} for the rest)` : text}`);
  }
  return parts.join('\n\n');
}

const names = (dir: string) => { try { return readdirSync(dir); } catch { return [] as string[]; } };

/**
 * 0.49: plain facts about the project for the top of the coding prompt: the operating system, the
 * module style (the 0.49 bench: every model wrote require() in a "type": "module" project, and
 * export in a page's classic script), and how its tests run.
 */
export function projectFacts(dir: string, platform: string = process.platform): string[] {
  const facts: string[] = [];
  if (platform === 'win32') facts.push('This computer runs Windows: there is no bash. Run the project\'s tests and scripts with project.run (one command, no pipes or &&); never stop, kill or start other programs (no Stop-Process, taskkill or kill).');
  let pkg: Record<string, unknown> | null = null;
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); } catch { /* none or broken */ }
  if (pkg) {
    if (pkg.type === 'module') facts.push('package.json says "type": "module": .js files are ES modules. Use import/export, never require() or module.exports (and no require.main; use import.meta.url to check if a file is run directly).');
    else facts.push('package.json has no "type": "module": .js files are CommonJS. Use require() and module.exports in .js files (import/export only in .mjs files).');
    const test = (pkg.scripts as Record<string, string> | undefined)?.test;
    if (test && !/no test specified/.test(test)) facts.push(`Tests: "npm test" runs ${test} (run it with project.run).`);
  }
  const has = (n: string) => existsSync(join(dir, n));
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { /* unreadable */ }
  const py = names.some((n) => n.endsWith('.py')) || has('pyproject.toml') || has('requirements.txt');
  if (py) {
    const tests = names.filter((n) => /^test_.*\.py$|_test\.py$/.test(n)).length + (has('tests') ? 1 : 0);
    if (has('pytest.ini') || (has('pyproject.toml') && /pytest/.test(safeRead(join(dir, 'pyproject.toml'))))) facts.push('Tests: pytest.');
    else if (tests) facts.push('Python tests are in test_*.py files (run them with project.run: python -m pytest, or python -m unittest when pytest is not installed).');
  }
  // Web pages: which scripts they load as classic scripts (no import/export there) or as modules.
  for (const page of names.filter((n) => /\.html?$/i.test(n)).slice(0, 3)) {
    const html = safeRead(join(dir, page));
    const tags = [...html.matchAll(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>/gi)];
    const classic = tags.filter((t) => !/type=["']module["']/i.test(t[1] + t[3])).map((t) => t[2]);
    const modules = tags.filter((t) => /type=["']module["']/i.test(t[1] + t[3])).map((t) => t[2]);
    if (classic.length) facts.push(`${page} loads ${classic.join(', ')} as classic script${classic.length > 1 ? 's' : ''}: no import/export in ${classic.length > 1 ? 'them' : 'it'} (share code through globals, or switch the tag to type="module").`);
    if (modules.length) facts.push(`${page} loads ${modules.join(', ')} as ES module${modules.length > 1 ? 's' : ''} (import/export).`);
  }
  return facts;
}

const safeRead = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

/** The coding prompt, added to the user's own system prompt instead of Work's office one. */
export function codingPrompt(folder: string): string {
  const git = existsSync(join(folder, '.git')) ? ' It is a git repository (git.status shows what changed).' : '';
  const notes = projectNotes(folder);
  const facts = projectFacts(folder);
  return `\n\nYou are Lotus's coding agent, working in the user's project folder: ${folder}.${git}
Relative paths start in that folder. You change the real files there: the user expects working code, not advice.${facts.length ? `
Facts about this project (follow them):
${facts.map((f) => `- ${f}`).join('\n')}` : ''}
How to work:
- Look first: find the files that matter (the map below names each file's functions and classes; files.search finds text, or patterns with regex true, in files picked with glob such as "*.py"), then read them with files.read before you change them.
- files.read shows each line with its number ("12| "). The number is not part of the file: never copy it into files.edit or files.write. For a long file, read only the part you need with start_line and end_line.
- Read each file once, and again only after it changed. Don't keep re-reading: what you read stays in your earlier steps.
- Make the change in the project's files. Change part of a file with files.edit (copy the old text exactly). Write a new file, or rewrite a whole file, with files.write (the whole content, never "…rest unchanged"). Rename or move with files.move and delete with files.delete; then fix every import, link and test that used the old name.
- Keep the project's style, language and structure. Change only what the request needs, and keep everything that already worked working.
- Check your work by running it: project.run runs one command in the project folder, like a terminal (npm test, python -m unittest, node app.js, python convert.py 100 --from c --to f). Run the tests before and after a fix. For a quick experiment that isn't part of the project, code.run runs code in an empty box.
- Lotus checks too: after each change it reports syntax and import problems (fix them at once), and before you finish it runs the tests and opens web pages in a hidden browser. If something fails you get the error: fix it, then finish. When the checks pass and the request is done, stop and write your summary (don't keep polishing working code).
- For a job of several steps, call plan.set first and tick the steps off with plan.check.
- If something is truly the user's choice, use ask.user; otherwise decide sensibly yourself and finish the job.
- Never paste whole files into your answer. Finish with a short summary: which files you changed and what to try.${notes ? `
The project's own notes and README (follow them; the user's request wins where they differ):
${notes}` : ''}
Files in the project (with the names each code file defines):
${projectOutline(folder)}`;
}

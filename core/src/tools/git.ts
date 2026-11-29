// 0.33 git tools: in a project folder that uses git, the agent can see what changed, save its changes
// as a commit with a clear message, and open a GitHub pull request.
//
//   git.status   what changed, the branch, where it is pushed            (read)
//   git.commit   stage and commit the changes in the folder               (asks first: changes the project's history)
//   git.pr       push to a new branch and open a pull request             (asks first: sends the code to GitHub)
//
// Uses the git (and GitHub CLI "gh", when there is one) already on this computer, with the user's own
// sign-in. Commands run as argument lists, never through a shell. Only folders the user allowed.

import type { Tool, ToolCtx, ToolResult } from '../agent/types';
import { resolveInFolders } from './files';

const TIMEOUT = 60_000;

export interface GitIO {
  /** Runs a program in `cwd` and returns its exit code and output. */
  run(cmd: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; out: string; err: string }>;
  which(name: string): string | null;
}

export const realGit: GitIO = {
  which: (n) => Bun.which(n),
  async run(cmd, cwd, signal) {
    const p = Bun.spawn(cmd, { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GIT_EDITOR: 'true', LC_ALL: 'C' } } as Parameters<typeof Bun.spawn>[1]);
    const t = setTimeout(() => p.kill(), TIMEOUT);
    const stop = () => p.kill();
    signal?.addEventListener('abort', stop, { once: true });
    const [out, err] = await Promise.all([new Response(p.stdout as ReadableStream).text(), new Response(p.stderr as ReadableStream).text()]);
    const code = await p.exited;
    clearTimeout(t);
    signal?.removeEventListener('abort', stop);
    return { code, out, err };
  },
};

let io: GitIO = realGit;
/** Tests: a fake git. */
export const __setGitIO = (x: GitIO | null) => { io = x ?? realGit; };

/** "feat: add login page" → "lotus/add-login-page". */
export function branchName(title: string, now = new Date()): string {
  const slug = String(title ?? '').toLowerCase().replace(/^[a-z]+(\([^)]*\))?:\s*/, '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `lotus/${slug || `changes-${now.toISOString().slice(0, 10)}`}`;
}

/** A GitHub "owner/repo" from a remote address (https or ssh), or null for another host. */
export function githubRepo(remote: string): string | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(remote ?? '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** git status --porcelain lines → plain words ("changed: src/app.ts"). */
export function statusLines(porcelain: string): { path: string; state: 'new' | 'changed' | 'deleted' | 'renamed' }[] {
  const out: { path: string; state: 'new' | 'changed' | 'deleted' | 'renamed' }[] = [];
  for (const line of porcelain.split('\n')) {
    if (line.length < 4) continue;
    const xy = line.slice(0, 2), path = line.slice(3).replace(/^"|"$/g, '');
    const state = xy.includes('?') || xy.includes('A') ? 'new' : xy.includes('D') ? 'deleted' : xy.includes('R') ? 'renamed' : 'changed';
    out.push({ path: path.includes(' -> ') ? path.split(' -> ')[1] : path, state });
  }
  return out;
}

const fail = (text: string, summary = text.slice(0, 80)): ToolResult => ({ ok: false, text, summary });

/** The repository a folder belongs to, checked against the folders Lotus may use. */
async function repoOf(raw: unknown, ctx: ToolCtx): Promise<{ root: string; dir: string; git: string } | ToolResult> {
  const git = io.which('git');
  if (!git) return fail('Git is not installed on this computer. Install it from git-scm.com, then try again.', 'Git is not installed');
  const r = resolveInFolders(ctx.folders, raw || ctx.folders[0]);
  if ('error' in r) return fail(r.error, 'Folder not allowed');
  const top = await io.run([git, 'rev-parse', '--show-toplevel'], r.path, ctx.signal);
  if (top.code !== 0) return fail(`${r.path} is not a git project (no .git folder). Ask the user whether to start one with "git init".`, 'Not a git project');
  return { root: top.out.trim(), dir: r.path, git };
}

const isResult = (x: unknown): x is ToolResult => !!x && typeof x === 'object' && 'ok' in x && 'summary' in x;

export const gitStatus: Tool = {
  name: 'git.status', label: 'Checking the project', risk: 'read',
  description: 'See what changed in a git project folder: the branch, changed files, and whether it is on GitHub. Use before git.commit.',
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'The project folder (default: the first allowed folder).' } } },
  describe: (a) => `See what changed in ${String(a.path || 'the project')}`,
  async run(a, ctx) {
    const repo = await repoOf(a.path, ctx);
    if (isResult(repo)) return repo;
    const [st, br, rem, log] = await Promise.all([
      io.run([repo.git, 'status', '--porcelain', '--', repo.dir], repo.root, ctx.signal),
      io.run([repo.git, 'branch', '--show-current'], repo.root, ctx.signal),
      io.run([repo.git, 'remote', 'get-url', 'origin'], repo.root, ctx.signal),
      io.run([repo.git, 'log', '-5', '--format=%h %s'], repo.root, ctx.signal),
    ]);
    const files = statusLines(st.out);
    const gh = githubRepo(rem.out);
    const text = [`Project: ${repo.root}`, `Branch: ${br.out.trim() || '(none yet)'}`, `GitHub: ${gh ?? (rem.out.trim() ? rem.out.trim() : 'not connected (no "origin")')}`,
      files.length ? `Changed (${files.length}):\n${files.slice(0, 60).map((f) => `${f.state}: ${f.path}`).join('\n')}` : 'No changes to save.',
      log.out.trim() ? `Last commits:\n${log.out.trim()}` : ''].filter(Boolean).join('\n');
    return { ok: true, text, summary: files.length ? `${files.length} change${files.length === 1 ? '' : 's'} on ${br.out.trim() || 'a new branch'}` : 'Nothing changed', data: { root: repo.root, branch: br.out.trim(), github: gh, files } };
  },
};

export const gitCommit: Tool = {
  name: 'git.commit', label: 'Saving the changes (commit)', risk: 'risky',
  description: 'Save the changes in a git project folder as a commit with a clear message (what changed and why, in the project’s style). Commits only files in that folder.',
  parameters: { type: 'object', properties: {
    message: { type: 'string', description: 'The commit message: a short first line (under 70 characters), then a blank line and details if useful.' },
    path: { type: 'string', description: 'The project folder (default: the first allowed folder).' },
    files: { type: 'array', items: { type: 'string' }, description: 'Only these files (default: every change in the folder).' },
  }, required: ['message'] },
  describe: (a) => `Commit${Array.isArray(a.files) && a.files.length ? ` ${a.files.length} file${a.files.length === 1 ? '' : 's'}` : ' the changes'}: “${String(a.message ?? '').split('\n')[0].slice(0, 70)}”`,
  async run(a, ctx) {
    const msg = String(a.message ?? '').trim();
    if (!msg) return fail('A commit needs a message.');
    const repo = await repoOf(a.path, ctx);
    if (isResult(repo)) return repo;
    const only: string[] = [];
    for (const f of Array.isArray(a.files) ? a.files : []) {
      const r = resolveInFolders(ctx.folders, f.startsWith('/') || /^[a-z]:/i.test(f) ? f : `${repo.dir}/${f}`);
      if ('error' in r) return fail(r.error, 'File not allowed');
      only.push(r.path);
    }
    const add = await io.run([repo.git, 'add', '-A', '--', ...(only.length ? only : [repo.dir])], repo.root, ctx.signal);
    if (add.code !== 0) return fail(`git add failed: ${add.err.trim() || add.out.trim()}`, 'Could not stage the changes');
    const staged = await io.run([repo.git, 'diff', '--cached', '--name-only'], repo.root, ctx.signal);
    if (!staged.out.trim()) return { ok: true, text: 'There was nothing to commit: the files are the same as in the last commit.', summary: 'Nothing to commit', data: { empty: true } };
    // Without a name and email in git's settings, the commit says it was made by Lotus.
    const name = (await io.run([repo.git, 'config', 'user.name'], repo.root, ctx.signal)).out.trim();
    const who = name ? [] : ['-c', 'user.name=Lotus', '-c', 'user.email=lotus@localhost'];
    const c = await io.run([repo.git, ...who, 'commit', '-m', msg], repo.root, ctx.signal);
    if (c.code !== 0) return fail(`git commit failed: ${c.err.trim() || c.out.trim()}`, 'Commit failed');
    const head = (await io.run([repo.git, 'log', '-1', '--format=%h'], repo.root, ctx.signal)).out.trim();
    const n = staged.out.trim().split('\n').length;
    return { ok: true, text: `Committed ${head}: ${msg.split('\n')[0]} (${n} file${n === 1 ? '' : 's'})`, summary: `Saved ${n} file${n === 1 ? '' : 's'} · ${head}`, data: { commit: head, files: staged.out.trim().split('\n') } };
  },
};

export const gitPr: Tool = {
  name: 'git.pr', label: 'Opening a pull request', risk: 'risky',
  description: 'Send the committed changes to GitHub on their own branch and open a pull request for the user to review. Commit first with git.commit.',
  parameters: { type: 'object', properties: {
    title: { type: 'string', description: 'The pull request title.' },
    body: { type: 'string', description: 'What changed and why, and how it was checked (Markdown).' },
    path: { type: 'string', description: 'The project folder (default: the first allowed folder).' },
    draft: { type: 'boolean', description: 'Open it as a draft.' },
  }, required: ['title'] },
  describe: (a) => `Push to GitHub and open a pull request: “${String(a.title ?? '').slice(0, 80)}”`,
  async run(a, ctx) {
    const title = String(a.title ?? '').trim();
    if (!title) return fail('A pull request needs a title.');
    const repo = await repoOf(a.path, ctx);
    if (isResult(repo)) return repo;
    const rem = await io.run([repo.git, 'remote', 'get-url', 'origin'], repo.root, ctx.signal);
    const gh = githubRepo(rem.out);
    if (!gh) return fail(rem.out.trim() ? `This project is pushed to ${rem.out.trim()}, not GitHub. Lotus opens pull requests on GitHub only.` : 'This project is not connected to GitHub (it has no "origin"). Ask the user to create the repository on GitHub first.', 'Not on GitHub');
    let branch = (await io.run([repo.git, 'branch', '--show-current'], repo.root, ctx.signal)).out.trim();
    const def = ((await io.run([repo.git, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], repo.root, ctx.signal)).out.trim().replace(/^origin\//, '')) || 'main';
    // Never push straight to the main branch: the changes go on a branch of their own.
    if (!branch || branch === def || branch === 'main' || branch === 'master') {
      let name = branchName(title);
      for (let k = 2; (await io.run([repo.git, 'rev-parse', '--verify', '--quiet', name], repo.root, ctx.signal)).code === 0 && k < 20; k++) name = `${branchName(title)}-${k}`;
      const sw = await io.run([repo.git, 'switch', '-c', name], repo.root, ctx.signal);
      if (sw.code !== 0) return fail(`Could not make a branch: ${sw.err.trim()}`, 'Could not make a branch');
      branch = name;
    }
    const push = await io.run([repo.git, 'push', '-u', 'origin', branch], repo.root, ctx.signal);
    if (push.code !== 0) return fail(`git push failed: ${push.err.trim() || push.out.trim()}\nThe user may need to sign in to GitHub on this computer (for example with "gh auth login").`, 'Push failed');
    const compare = `https://github.com/${gh}/compare/${encodeURIComponent(def)}...${encodeURIComponent(branch)}?expand=1`;
    const ghExe = io.which('gh');
    if (ghExe) {
      const pr = await io.run([ghExe, 'pr', 'create', '--repo', gh, '--head', branch, '--base', def, '--title', title, '--body', String(a.body ?? '').trim() || title, ...(a.draft ? ['--draft'] : [])], repo.root, ctx.signal);
      const url = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(`${pr.out}\n${pr.err}`)?.[0];
      if (url) return { ok: true, text: `Opened the pull request: ${url}`, summary: `Pull request opened · ${url.replace('https://github.com/', '')}`, data: { url, branch } };
    }
    return { ok: true, text: `Pushed the branch ${branch}. Open this link to create the pull request (the GitHub app "gh" is not set up on this computer): ${compare}`, summary: `Branch pushed · open the link to finish`, data: { url: compare, branch, needsClick: true } };
  },
};

export const GIT_TOOLS = [gitStatus, gitCommit, gitPr];

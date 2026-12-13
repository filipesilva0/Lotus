// 0.33 code.run: the agent runs a short program in the locked box (sandbox.ts) and reads what it printed
// and touched. Asks first by default (risk "risky"); a Shell or PowerShell script always asks, even in
// "Never ask", because the box can't hold a script that is a program of its own.

import { basename } from 'node:path';
import type { Tool } from '../agent/types';
import { privacyFromSettings } from '../../../src/lib/netPolicy';
import { LANG_LABEL, langOf, runCode, runSummary, unboxed, type CodeResult, type Touched } from '../sandbox';
import { resolveInFolders } from './files';

const MAX_TEXT = 6000;

export function touchedLines(t: Touched[]): string[] {
  const verb: Record<Touched['change'], string> = { created: 'Made', changed: 'Changed', deleted: 'Deleted', read: 'Read', blocked: 'Refused' };
  return t.map((x) => `${verb[x.change]}: ${x.path}${x.why ? ` (tried to ${x.why})` : ''}${x.bytes !== undefined && x.change !== 'deleted' ? ` · ${x.bytes.toLocaleString('en')} bytes` : ''}`);
}

/** What the model reads back: output, errors and what the code touched, kept short. */
export function codeResultText(r: CodeResult): string {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(cut)` : s);
  const parts = [runSummary(r)];
  if (r.stdout.trim()) parts.push(`Output:\n${cut(r.stdout.trimEnd(), MAX_TEXT)}`);
  if (r.stderr.trim()) parts.push(`Errors:\n${cut(r.stderr.trimEnd(), 3000)}`);
  if (!r.stdout.trim() && !r.stderr.trim()) parts.push('(it printed nothing)');
  if (r.touched.length) parts.push(`What it touched (folder Lotus Studio/${r.folder}):\n${touchedLines(r.touched).join('\n')}`);
  return parts.join('\n\n');
}

/**
 * 0.49 safety (bench, Qwen 3 Coder 30B): a PowerShell test ended with "Stop-Process -Name node -Force",
 * which closed every Node program on the PC. Shell and PowerShell code that stops or starts programs by
 * name is never run in coding mode, and asks with a plain warning everywhere else.
 */
const PROCESS_CMDS = /\b(?:stop-process|spps|taskkill|tskill|pkill|killall|kill|start-process|saps|shutdown|restart-computer|stop-computer|wmic\s+process)\b/i;
export function processControl(lang: string | null, code: string): string | null {
  if (!lang || !unboxed(lang as Parameters<typeof unboxed>[0])) return null;
  const m = PROCESS_CMDS.exec(code);
  return m ? m[0] : null;
}

export const codeRun: Tool = {
  name: 'code.run', label: 'Running code', risk: 'risky',
  description: 'Run a short program and read its output: to calculate, test code you wrote, convert or analyse data, or make a chart or file. JavaScript and TypeScript always work; Python only if installed. It runs in a locked box: its own empty folder, offline unless online is true, no other programs, 30 second limit. Files it makes stay in that folder. Print the results you need.',
  parameters: { type: 'object', properties: {
    language: { type: 'string', description: 'The language.', enum: ['javascript', 'typescript', 'python', 'shell', 'powershell'], aliases: { js: 'javascript', node: 'javascript', ts: 'typescript', py: 'python', python3: 'python', bash: 'shell', sh: 'shell', ps1: 'powershell', pwsh: 'powershell' } },
    code: { type: 'string', description: 'The whole program. Print what you need to see.' },
    inputs: { type: 'array', items: { type: 'string' }, description: 'Files from the user’s folders to copy into the box first (the code opens them by file name). The originals are not changed.' },
    online: { type: 'boolean', description: 'Let the code use the internet (only when the job needs it, such as downloading data).' },
    seconds: { type: 'integer', description: 'Time limit in seconds (default 30, at most 300).' },
  }, required: ['language', 'code'] },
  describe: (a) => {
    const lang = langOf(a.language) ?? 'javascript';
    const first = String(a.code ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 80) ?? '';
    return `Run ${LANG_LABEL[lang]} code${a.online ? ' (online)' : ''}${first ? `: ${first}` : ''}`;
  },
  destructive: (a) => {
    const lang = langOf(a.language);
    const proc = processControl(lang, String(a.code ?? ''));
    if (lang && proc) return `This ${LANG_LABEL[lang]} script uses "${proc}", which can close or start other programs on this computer (not only its own)`;
    return lang && unboxed(lang) ? `${LANG_LABEL[lang]} scripts run outside the locked box, with your permissions on this computer.` : null;
  },
  async run(a, ctx) {
    const lang = langOf(a.language);
    if (!lang) return { ok: false, text: 'Lotus can run javascript, typescript, python, shell and powershell code.', summary: 'Unknown language' };
    const code = String(a.code ?? '');
    if (!code.trim()) return { ok: false, text: 'There is no code to run.', summary: 'No code' };
    const proc = ctx.coding ? processControl(lang, code) : null;
    if (proc) return { ok: false, text: `Lotus refused to run this: "${proc}" can close or start other programs on the user's computer, not only the ones your code started. Don't stop, kill or start programs from a script. To test code, run it with JavaScript or Python in code.run (pass project files in inputs), and print the results.`, summary: 'Refused: stops or starts programs' };
    const inputs: { name: string; from: string }[] = [];
    for (const raw of Array.isArray(a.inputs) ? a.inputs.slice(0, 20) : []) {
      const r = resolveInFolders(ctx.folders, raw);
      if ('error' in r) return { ok: false, text: r.error, summary: 'File not allowed' };
      inputs.push({ name: basename(r.path), from: r.path });
    }
    const privacy = privacyFromSettings(ctx.kvGet('lotus.settings.v1'));
    ctx.progress(`${LANG_LABEL[lang]} · running`);
    let r: CodeResult;
    try {
      r = await runCode({ code, lang, studio: ctx.studio, inputs, online: a.online === true && !privacy, timeoutMs: typeof a.seconds === 'number' ? a.seconds * 1000 : undefined, signal: ctx.signal });
    } catch (e) {
      return { ok: false, text: (e as Error).message, summary: (e as Error).message.slice(0, 80) };
    }
    return {
      ok: r.ok, text: codeResultText(r), summary: runSummary(r), media: r.media,
      data: { code: { lang, exitCode: r.exitCode, folder: r.folder, touched: r.touched, offline: r.offline, timedOut: r.timedOut, stdout: r.stdout.slice(0, 4000), stderr: r.stderr.slice(0, 2000) } },
    };
  },
};

export const CODE_TOOLS = [codeRun];

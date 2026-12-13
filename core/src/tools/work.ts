// Work mode tools (session 16): a plan the user can watch, artifacts saved as real files, helper
// agents for separate parts of a job, and questions back to the user.
//
//   plan.set        the steps the agent will take (shown as a checklist)
//   plan.check      tick one off
//   artifact.write  create or replace a deliverable (Word, Excel, PowerPoint, HTML page, Markdown, CSV, SVG, code)
//                   in Lotus Studio/Work/<work id>/
//   artifact.read   read one back to revise it
//   agent.delegate  hand a self-contained part of the job to a helper agent, get its result back
//   agents.deploy   (0.11.0) start several helper agents at once on independent parts, get all results
//   ask.user        ask a question (with optional choices) and wait for the answer

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Tool } from '../agent/types';
import { officeFile } from './office';
import { OFFICE_LABEL } from '../../../src/lib/officeText';

const KINDS: Record<string, string> = {
  '.md': 'document', '.markdown': 'document', '.txt': 'document',
  '.html': 'page', '.htm': 'page',
  '.csv': 'table', '.tsv': 'table',
  '.svg': 'image', '.json': 'data',
  '.docx': 'word', '.xlsx': 'spreadsheet', '.pptx': 'slides',
  '.py': 'code', '.js': 'code', '.ts': 'code', '.tsx': 'code', '.jsx': 'code', '.css': 'code', '.sh': 'code', '.ps1': 'code', '.sql': 'code', '.java': 'code', '.c': 'code', '.cpp': 'code', '.rs': 'code', '.go': 'code', '.rb': 'code', '.php': 'code', '.yaml': 'code', '.yml': 'code', '.toml': 'code',
};
/** 0.21: what the video tools save. Listed and played in the Artifacts panel, never written by artifact.write. */
const MEDIA: Record<string, string> = {
  '.mp4': 'video', '.webm': 'video', '.mov': 'video', '.m4v': 'video', '.mkv': 'video',
  '.wav': 'audio', '.mp3': 'audio', '.m4a': 'audio', '.ogg': 'audio', '.flac': 'audio',
  '.png': 'picture', '.jpg': 'picture', '.jpeg': 'picture', '.webp': 'picture', '.srt': 'document',
};
/** 0.51: finished books (book.export): listed and opened, never written as text. */
const BINARY: Record<string, string> = { '.epub': 'ebook', '.pdf': 'pdf' };
export const artifactKind = (file: string) => KINDS[extname(file).toLowerCase()] ?? MEDIA[extname(file).toLowerCase()] ?? BINARY[extname(file).toLowerCase()] ?? 'file';
export const isBinaryKind = (kind: string) => kind === 'ebook' || kind === 'pdf';
/** Files the panel shows as media (not read as text). */
export const isMediaKind = (kind: string) => kind === 'video' || kind === 'audio' || kind === 'picture';

/** 0.21: Word, Excel and PowerPoint files (built from text by tools/office.ts). */
export const isOfficeKind = (kind: string) => kind === 'word' || kind === 'spreadsheet' || kind === 'slides';

/** A safe file name inside the work folder: no folders, no tricks, a known extension. */
export function safeName(raw: string, fallbackTitle = 'artifact'): string | null {
  let n = basename(String(raw ?? '').replace(/\\/g, '/')).trim().replace(/[\u0000-\u001f<>:"|?*]/g, '').replace(/\s+/g, ' ');
  if (!n || n === '.' || n === '..') n = `${fallbackTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artifact'}.md`;
  if (!extname(n)) n += '.md';
  if (!(extname(n).toLowerCase() in KINDS)) return null;
  return n.slice(0, 120);
}

export interface ArtifactInfo { file: string; title: string; kind: string; bytes: number; updated: number }

/** The artifacts in a work folder, newest first (the Work page's right panel). */
export function listArtifacts(dir: string): ArtifactInfo[] {
  if (!existsSync(dir)) return [];
  let titles: Record<string, string> = {};
  try { titles = JSON.parse(readFileSync(join(dir, '.titles.json'), 'utf8')); } catch { /* none yet */ }
  return readdirSync(dir).filter((f) => !f.startsWith('.')).map((f) => {
    const st = statSync(join(dir, f));
    return st.isFile() ? { file: f, title: titles[f] ?? f, kind: artifactKind(f), bytes: st.size, updated: st.mtimeMs } : null;
  }).filter((a): a is ArtifactInfo => !!a).sort((a, b) => b.updated - a.updated);
}

export const planSet: Tool = {
  name: 'plan.set', label: 'Planning', risk: 'read',
  description: 'Write down your plan as a short list of concrete steps before starting a bigger job (3–8 steps). The user sees it as a checklist, so name each step by what it makes or does for them, in plain words ("Write the script", "Record the voiceover", "Film shot 1 of 3"), never by tool names ("call voice.list"). Call it again to change the plan.',
  parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'string' }, description: 'The steps, in order, each a few plain words the user understands (no tool names).' } }, required: ['steps'] },
  async run(a) {
    const steps = (Array.isArray(a.steps) ? a.steps : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 12);
    if (!steps.length) return { ok: false, text: 'The plan needs at least one step.', summary: 'Empty plan' };
    return { ok: true, text: `Plan saved with ${steps.length} steps. Tick each one off with plan.check when it is done.`, summary: `${steps.length}-step plan`, data: { plan: steps } };
  },
};

export const planCheck: Tool = {
  name: 'plan.check', label: 'Ticking off a step', risk: 'read',
  description: 'Mark a step of your plan as done (1 is the first step).',
  parameters: { type: 'object', properties: { step: { type: 'integer', description: 'Step number, starting at 1.' }, note: { type: 'string', description: 'Optional few words on the result.' } }, required: ['step'] },
  async run(a) {
    const n = Number(a.step);
    if (!(n >= 1)) return { ok: false, text: 'step must be 1 or more.', summary: 'Bad step number' };
    return { ok: true, text: `Step ${n} marked done.`, summary: `Step ${n} done${a.note ? `: ${String(a.note).slice(0, 60)}` : ''}`, data: { checked: n } };
  },
};

/** 0.21: an Office file's text (Markdown or CSV) is kept beside it, for previews and revisions. */
const SOURCE_DIR = '.source';
const sourcePath = (dir: string, file: string) => join(dir, SOURCE_DIR, `${file}.txt`);
/** The text an Office artifact was made from, or null (not an Office file, or made outside Lotus). */
export function officeSource(dir: string, file: string): string | null {
  if (!isOfficeKind(artifactKind(file))) return null;
  try { return readFileSync(sourcePath(dir, file), 'utf8'); } catch { return null; }
}

export function saveTitle(dir: string, file: string, title: string): string {
  const titlesPath = join(dir, '.titles.json');
  let titles: Record<string, string> = {};
  try { titles = JSON.parse(readFileSync(titlesPath, 'utf8')); } catch { /* new */ }
  titles[file] = title.slice(0, 120) || file;
  writeFileSync(titlesPath, JSON.stringify(titles, null, 1));
  return titles[file];
}

/** Writes one artifact (Office files are built from their text). Shared by artifact.write and the answer clean-up. */
export async function saveArtifact(dir: string, file: string, content: string, title: string): Promise<{ file: string; title: string; kind: string; path: string; existed: boolean; bytes: number }> {
  mkdirSync(dir, { recursive: true });
  const full = join(dir, file);
  const existed = existsSync(full);
  const kind = artifactKind(file);
  let bytes = content.length;
  if (isOfficeKind(kind)) {
    const bin = await officeFile(file, content, title);
    if (!bin) throw new Error(`Lotus can't build ${file}.`);
    writeFileSync(full, bin);
    mkdirSync(join(dir, SOURCE_DIR), { recursive: true });
    writeFileSync(sourcePath(dir, file), content, 'utf8');
    bytes = bin.length;
  } else writeFileSync(full, content, 'utf8');
  return { file, title: saveTitle(dir, file, title || file), kind, path: full, existed, bytes };
}

export const artifactWrite: Tool = {
  name: 'artifact.write', label: 'Writing an artifact', risk: 'write',
  description: 'Save a deliverable for the user as a real file they can open, preview and keep. Pick the type the user asked for: a Word document (.docx; write the content as Markdown: # title, ## sections, lists, | tables |), an Excel spreadsheet (.xlsx; write CSV, first row = column names, "## Sheet name" starts another sheet, cells starting with = are formulas such as =SUM(B2:B9)), a PowerPoint deck (.pptx; Markdown, a line with --- between slides, # slide title, short bullets, "Notes:" then the speaker notes), a web page or app (.html, one self-contained file), a Markdown document (.md), a table (.csv), an image (.svg) or code (.py, .js…). Use the same filename again to replace it with a new version. Put the whole content in; never a summary of it.',
  parameters: { type: 'object', properties: {
    title: { type: 'string', description: 'A short human title in the language the user wrote in, e.g. "Trip budget" or "Orçamento da viagem".' },
    filename: { type: 'string', description: 'File name with extension, e.g. report.docx, budget.xlsx, pitch.pptx, landing.html, notes.md.' },
    content: { type: 'string', description: 'The full file content (Markdown for .docx and .pptx, CSV for .xlsx).' },
  }, required: ['title', 'filename', 'content'] },
  describe: (a) => `Save “${String(a.title ?? a.filename).slice(0, 80)}” as ${String(a.filename)}`,
  touches(a, ctx) {
    const file = ctx.workDir ? safeName(String(a.filename ?? ''), String(a.title ?? '')) : null;
    if (!ctx.workDir || !file) return [];
    return isOfficeKind(artifactKind(file)) ? [join(ctx.workDir, file), sourcePath(ctx.workDir, file)] : [join(ctx.workDir, file)];
  },
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Artifacts can only be saved in Work mode.', summary: 'Not in Work mode' };
    const file = safeName(String(a.filename ?? ''), String(a.title ?? ''));
    if (!file) return { ok: false, text: `That file type can't be an artifact. Use one of: ${Object.keys(KINDS).join(' ')}.`, summary: 'Unsupported file type' };
    const content = String(a.content ?? '');
    if (!content.trim()) return { ok: false, text: 'The content is empty. Write the whole file.', summary: 'Empty artifact' };
    if (content.length > 2_000_000) return { ok: false, text: 'That is over 2 MB; split it into smaller artifacts.', summary: 'Too large' };
    let r;
    try { r = await saveArtifact(ctx.workDir, file, content, String(a.title ?? file)); }
    catch (e) { return { ok: false, text: `Couldn't build ${file}: ${(e as Error).message}. Check the content's format and try again.`, summary: `Couldn't build ${file}` }; }
    const what = OFFICE_LABEL[r.kind] ?? 'file';
    return { ok: true, text: `${r.existed ? 'Updated' : 'Saved'} ${file} (${isOfficeKind(r.kind) ? `${what}, ${Math.max(1, Math.round(r.bytes / 1024))} KB` : `${content.length.toLocaleString()} characters`}). The user sees it as a card under your answer and can open it from there, so don't paste its content into your answer.`, summary: `${r.existed ? 'Updated' : 'Saved'} ${r.title} · ${file}`, data: { artifact: { file, title: r.title, kind: r.kind, path: r.path } } };
  },
};

export const artifactRead: Tool = {
  name: 'artifact.read', label: 'Reading an artifact', risk: 'read',
  description: 'Read an artifact you saved earlier in this piece of work (to revise or continue it). Word, Excel and PowerPoint files come back as the Markdown or CSV they were made from. Without a filename, lists them.',
  parameters: { type: 'object', properties: { filename: { type: 'string', description: 'The artifact file name.' } } },
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Artifacts exist only in Work mode.', summary: 'Not in Work mode' };
    const list = listArtifacts(ctx.workDir);
    if (!a.filename) return { ok: true, text: list.length ? list.map((x) => `- ${x.file} (${x.title}, ${x.kind})`).join('\n') : 'No artifacts yet.', summary: `${list.length} artifacts` };
    const media = list.find((x) => x.file.toLowerCase() === basename(String(a.filename)).toLowerCase() && isMediaKind(x.kind));
    if (media) return { ok: false, text: `${media.file} is a ${media.kind}, not text. Use video.inspect to look at it.`, summary: 'Not a text artifact' };
    const file = safeName(String(a.filename));
    const hit = file && list.find((x) => x.file.toLowerCase() === file.toLowerCase());
    if (!hit) return { ok: false, text: `No artifact called ${a.filename}. There are: ${list.map((x) => x.file).join(', ') || 'none'}.`, summary: 'Not found' };
    const office = isOfficeKind(hit.kind);
    const text = office ? officeSource(ctx.workDir, hit.file) : readFileSync(join(ctx.workDir, hit.file), 'utf8');
    if (text === null) return { ok: false, text: `${hit.file} wasn't made by Lotus in this work, so there is no text to read back. Write a new version with artifact.write.`, summary: 'No text for this file' };
    return { ok: true, text: text.length > 60_000 ? `${text.slice(0, 60_000)}\n…(cut at 60,000 characters)` : text, summary: `Read ${hit.title}` };
  },
};

export const agentDelegate: Tool = {
  name: 'agent.delegate', label: 'Working with a helper agent', risk: 'read',
  description: 'Give one self-contained part of the job to a helper agent (for example: research a topic, draft one section, check a file). It has the same tools except delegating, and returns its result to you. Use it to keep your own context small on long jobs.',
  parameters: { type: 'object', properties: {
    goal: { type: 'string', description: 'Exactly what the helper should do and return.' },
    context: { type: 'string', description: 'Anything it needs to know (facts, file names, constraints).' },
    name: { type: 'string', description: 'Optional name for the helper, e.g. "Researcher". Give it a face first with avatar.create if you like.' },
  }, required: ['goal'] },
  describe: (a) => `Helper: ${String(a.goal).slice(0, 100)}`,
  async run(a, ctx) {
    if (!ctx.delegate) return { ok: false, text: 'Helper agents are only available in Work mode.', summary: 'Not available here' };
    ctx.progress('Helper is working…');
    const r = await ctx.delegate(String(a.goal), String(a.context ?? ''), a.name ? String(a.name) : undefined);
    return { ok: r.ok, data: r.sources ? { sources: r.sources } : undefined, text: r.content || 'The helper returned nothing.', summary: `${a.name ? String(a.name).slice(0, 40) : 'Helper'} finished · ${r.steps} step${r.steps === 1 ? '' : 's'}` };
  },
};

/** "Researcher: find X" → name + goal; a plain line is just the goal. */
export function parseJob(raw: string): { name?: string; goal: string } {
  const t = String(raw ?? '').trim();
  const m = /^([A-Z][\w .'-]{0,30}?)\s*:\s+(\S[\s\S]*)$/.exec(t);
  return m && m[1].split(/\s+/).length <= 3 ? { name: m[1].trim(), goal: m[2].trim() } : { goal: t };
}

export const agentsDeploy: Tool = {
  name: 'agents.deploy', label: 'Deploying agents', risk: 'read',
  description: 'Start several helper agents at the same time, each on its own independent part of the job (e.g. research three topics, draft separate sections, check several files). Each has your tools except deploying, delegating and asking, works on its own, and returns its result; you get all results back to combine. The user sees every agent with its task and progress. Prefer this over doing independent parts one by one.',
  parameters: { type: 'object', properties: {
    tasks: { type: 'array', items: { type: 'string' }, description: 'One line per agent: "Name: exactly what it should do and return", e.g. "Researcher: find three budget keyboards with prices". 2–6 agents.' },
    context: { type: 'string', description: 'What every agent needs to know (facts, file names, constraints).' },
  }, required: ['tasks'] },
  describe: (a) => `Deploy ${Array.isArray(a.tasks) ? a.tasks.length : 0} agents`,
  async run(a, ctx) {
    if (!ctx.deploy) return { ok: false, text: 'Agents can only be deployed in Work mode.', summary: 'Not available here' };
    const jobs = (Array.isArray(a.tasks) ? a.tasks : []).map((x) => parseJob(String(x))).filter((j) => j.goal).slice(0, 6);
    if (!jobs.length) return { ok: false, text: 'Give at least one task, one line per agent.', summary: 'No tasks' };
    // Names must tell agents apart (each gets its own face).
    const seen = new Map<string, number>();
    jobs.forEach((j, i) => {
      const base = j.name || `Agent ${i + 1}`;
      const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
      seen.set(base.toLowerCase(), n);
      j.name = n > 1 ? `${base} ${n}` : base;
    });
    ctx.progress(`${jobs.length} agents working…`);
    const out = await ctx.deploy(jobs, String(a.context ?? ''));
    const ok = out.filter((r) => r.ok).length;
    const sources = out.flatMap((r) => r.sources ?? []);
    // 0.16.0: every researcher came back empty and the brief still got a made-up reference list.
    const none = out.some((r) => r.sources) && !sources.length
      ? '\n\n(Lotus) None of the agents found any web sources. Don\'t invent references, links or a reference list: say plainly in what you write that it was made without sources.'
      : '';
    return {
      ok: ok > 0,
      text: out.map((r) => `### ${r.name}${r.ok ? '' : ' (failed)'}\n${r.content || 'Returned nothing.'}`).join('\n\n') + none,
      summary: `${ok} of ${out.length} agents finished · ${out.map((r) => r.name).join(', ')}`.slice(0, 160),
      data: { agents: out.map((r) => ({ name: r.name, ok: r.ok, steps: r.steps })), sources },
    };
  },
};

export const askUser: Tool = {
  name: 'ask.user', label: 'Asking you', risk: 'read',
  description: 'Ask the user a question and wait for the answer, when you need a decision or missing information to continue (e.g. "The site needs a login. Should I continue with A, B or C?"). Offer 2–4 short choices when you can. Don\'t ask about things you can find out yourself.',
  parameters: { type: 'object', properties: {
    question: { type: 'string', description: 'The question, in one or two plain sentences.' },
    options: { type: 'array', items: { type: 'string' }, description: 'Optional short choices (2–4).' },
  }, required: ['question'] },
  async run(a, ctx) {
    if (!ctx.ask) return { ok: false, text: 'You cannot ask questions here; answer with what you have and say what is missing.', summary: 'Can\'t ask here' };
    const options = (Array.isArray(a.options) ? a.options : []).map(String).map((s) => s.trim()).filter(Boolean).slice(0, 4);
    const got = await ctx.ask(String(a.question), options);
    if (got === null) return { ok: false, text: 'Nobody answered within 30 minutes (the user may be away). Continue with the safest reasonable choice and say clearly which you took, or stop and say what you need.', summary: 'No answer within 30 minutes' };
    const answer = got.trim();
    if (!answer) return { ok: false, text: 'The user did not answer. Continue with the safest reasonable choice and say which you took, or stop.', summary: 'No answer' };
    return { ok: true, text: `The user answered: ${answer}`, summary: `You answered: ${answer.slice(0, 80)}` };
  },
};

export const WORK_TOOLS: Tool[] = [planSet, planCheck, artifactWrite, artifactRead, agentDelegate, agentsDeploy, askUser];

// ── 0.21: code never sits in the middle of a Work answer ────────────────────
const LANG_EXT: Record<string, string> = {
  html: '.html', htm: '.html', svg: '.svg', css: '.css', js: '.js', javascript: '.js', jsx: '.jsx', ts: '.ts', typescript: '.ts', tsx: '.tsx',
  py: '.py', python: '.py', sh: '.sh', bash: '.sh', shell: '.sh', powershell: '.ps1', ps1: '.ps1', sql: '.sql', java: '.java', c: '.c', cpp: '.cpp', 'c++': '.cpp',
  rust: '.rs', rs: '.rs', go: '.go', ruby: '.rb', rb: '.rb', php: '.php', yaml: '.yaml', yml: '.yaml', toml: '.toml', json: '.json', csv: '.csv', markdown: '.md', md: '.md',
};
const LANG_NAME: Record<string, string> = { '.html': 'Web page', '.svg': 'Image', '.csv': 'Table', '.md': 'Document', '.json': 'Data' };

/** Which code blocks leave the answer: any web page or SVG, and anything else of 6 lines or more. */
export function codeBlocksToMove(content: string): { start: number; end: number; lang: string; code: string; ext: string }[] {
  const out: { start: number; end: number; lang: string; code: string; ext: string }[] = [];
  const re = /(^|\n)[ \t]*(```|~~~)[ \t]*([\w+#.-]*)[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const lang = m[3].toLowerCase();
    const code = m[4];
    const looksHtml = /^\s*(<!doctype html|<html[\s>])/i.test(code);
    const ext = looksHtml ? '.html' : LANG_EXT[lang] ?? '.txt';
    const lines = code.split('\n').length;
    if (!(ext === '.html' || ext === '.svg' || lines >= 6)) continue;
    out.push({ start: m.index + m[1].length, end: m.index + m[0].length, lang, code, ext: ext === '.txt' ? '.md' : ext });
  }
  return out;
}

/**
 * The answer of a Work run, with its long code blocks saved as files in the work folder instead.
 * Each block becomes a line naming the file; the file shows as a card under the answer.
 */
export async function moveCodeToFiles(content: string, dir: string): Promise<{ content: string; saved: { file: string; title: string; kind: string; path: string }[] }> {
  const blocks = codeBlocksToMove(content);
  if (!blocks.length || !dir) return { content, saved: [] };
  const taken = new Set(listArtifacts(dir).map((a) => a.file.toLowerCase()));
  const saved: { file: string; title: string; kind: string; path: string }[] = [];
  let out = '', at = 0;
  for (const b of blocks) {
    // The title is the heading or the line just before the block ("Here is the landing page:").
    const before = content.slice(0, b.start).trimEnd().split('\n').pop() ?? '';
    const named = /<title>([^<]{2,80})<\/title>/i.exec(b.code)?.[1]?.trim() || before.replace(/^#+\s*/, '').replace(/[:：]\s*$/, '').replace(/[*_`]/g, '').trim().slice(0, 60);
    const title = named && named.length > 2 && named.length <= 60 ? named : (LANG_NAME[b.ext] ?? `Code (${b.lang || b.ext.slice(1)})`);
    const stem = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || (b.ext === '.html' ? 'page' : 'code');
    let file = `${stem}${b.ext}`;
    for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${stem}-${n}${b.ext}`;
    taken.add(file.toLowerCase());
    const r = await saveArtifact(dir, file, b.code, title);
    saved.push({ file, title: r.title, kind: r.kind, path: r.path });
    out += `${content.slice(at, b.start)}*Saved as ${file}.*`;
    at = b.end;
  }
  out += content.slice(at);
  return { content: out.replace(/\n{3,}/g, '\n\n').trim(), saved };
}

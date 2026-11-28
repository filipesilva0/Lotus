// 0.26: the island and quick helpers. Shelf conversions (more formats, the encoder this PC has, progress,
// stop), quick thoughts into a notes file, clipboard history, snippets and links, long-job notifications,
// Now playing details, Quick translate, Ask about my screen, and Codex approvals.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Shelf, convertArgs, convertProgress, convertedName, mp4Encoders, shelfTargets } from '../src/shelf';
import { ENCODERS } from '../src/video/ffmpeg';
import { appendNote, dayHeading, noteAppendText, noteEntry, notesFileName } from '../src/quickNotes';
import { openDb } from '../src/db';
import { startServer } from '../src/server';
import { isLongTarget, targetLabel } from '../../src/island/shelfRules';
import { CLIP_HISTORY_MAX, addClip, clearClips, clipAge, looksSecret, parseClips, removeClip, searchClips, toggleClipPin } from '../../src/island/clipHistory';
import { MAX_SNIPPETS, addSnippet, isLink, removeSnippet, renameSnippet, snippetLabel } from '../../src/island/snippets';
import { doneNotice, justFinished, shouldNotify } from '../../src/island/longJobs';
import { keptMessage, thoughtTarget } from '../../src/island/thoughts';
import { shouldPauseMusic, songProgress } from '../../src/island/nowPlaying';
import { ACTIONS, pinnable } from '../../src/island/actions';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'lotus-v026-')); dirs.push(d); return d; };
const stops: (() => void)[] = [];
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* locked on Windows */ } }); });
const ROOT = join(import.meta.dir, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const GPL_ONLY = ['boxblur', 'eq=', 'hqdn3d', 'delogo', 'cropdetect', 'smartblur', 'stereo3d', 'libx265', 'frei0r'];

describe('shelf: more formats', () => {
  test('pictures, sounds and videos each get their own choices', () => {
    expect(shelfTargets('photo.png')).toEqual(['jpg', 'webp']);
    expect(shelfTargets('photo.jpeg')).toEqual(['png', 'webp']);
    expect(shelfTargets('photo.webp')).toEqual(['png', 'jpg']);
    expect(shelfTargets('memo.wav')).toEqual(['mp3', 'm4a']);
    expect(shelfTargets('clip.webm')).toEqual(['mp4', 'small', 'gif', 'mp3']);
    expect(targetLabel('small')).toBe('Smaller');
    expect(targetLabel('webp')).toBe('WEBP');
    expect(isLongTarget('talk.mov', 'mp4')).toBe(true);
    expect(isLongTarget('photo.png', 'jpg')).toBe(false);
  });
  test('output names', () => {
    expect(convertedName('talk.mov', 'mp4')).toBe('talk.mp4');
    expect(convertedName('talk.mov', 'small')).toBe('talk (smaller).mp4');
    expect(convertedName('a.b.png', 'webp')).toBe('a.b.webp');
  });
  test("MP4 uses the encoder this PC has, not only libx264 (the LGPL FFmpeg Lotus installs has none)", () => {
    const nv = ENCODERS.find((e) => e.name === 'h264_nvenc')!;
    const mf = ENCODERS.find((e) => e.name === 'h264_mf')!;
    const a = convertArgs('in.mov', 'out.mp4', 'mp4', nv);
    expect(a).toContain('h264_nvenc');
    expect(a).not.toContain('libx264');
    expect(convertArgs('in.mov', 'out.mp4', 'small', mf).join(' ')).toContain("scale='min(1280,iw)':-2");
    expect(mp4Encoders(ENCODERS).every((e) => e.container === 'mp4')).toBe(true);
    expect(mp4Encoders(ENCODERS).some((e) => e.name === 'libvpx-vp9')).toBe(false);
    // Every command prints progress and uses only LGPL parts.
    for (const t of ['mp4', 'small', 'webm', 'gif', 'mp3', 'm4a', 'wav', 'png', 'jpg', 'webp'] as const) {
      const args = convertArgs('in', 'out', t, mf);
      expect(args).toContain('-stats');
      for (const bad of GPL_ONLY) expect(args.join(' ')).not.toContain(bad);
    }
  });
  test('progress from FFmpeg lines', () => {
    expect(convertProgress('frame=  48 fps=0.0 q=28.0 size=0kB time=00:00:05.00 bitrate', 20)).toBeCloseTo(0.25);
    expect(convertProgress('time=00:01:00.00', 20)).toBe(0.99);
    expect(convertProgress('time=00:00:05.00', 0)).toBeNull();
    expect(convertProgress('Press [q] to stop', 20)).toBeNull();
  });
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
describe.skipIf(!hasFfmpeg)('shelf conversions with a real FFmpeg', () => {
  const tools = { ffmpeg: 'ffmpeg', ffprobe: spawnSync('ffprobe', ['-version']).status === 0 ? 'ffprobe' : null };
  test('a picture to JPG and WebP', async () => {
    const studio = tmp();
    const shelf = new Shelf(studio);
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '1', join(shelf.dir(), 'dot.png')]);
    const jpg = await shelf.convert(tools, 'dot.png', 'jpg');
    expect(jpg.name).toBe('dot.jpg');
    expect(jpg.bytes).toBeGreaterThan(100);
    const enc = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout;
    if (/libwebp/.test(enc)) expect((await shelf.convert(tools, 'dot.png', 'webp')).name).toBe('dot.webp');
  });
  test('a video to a smaller MP4 reports progress', async () => {
    const studio = tmp();
    const shelf = new Shelf(studio);
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=1920x1080:rate=30', '-f', 'lavfi', '-i', 'sine=duration=3', '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac', join(shelf.dir(), 'big.mov')]);
    const seen: number[] = [];
    const out = await shelf.convert(tools, 'big.mov', 'small', undefined, (p) => seen.push(p));
    expect(out.name).toBe('big (smaller).mp4');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((p) => p >= 0 && p < 1)).toBe(true);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width', '-of', 'csv=p=0', join(shelf.dir(), out.name)], { encoding: 'utf8' });
    if (probe.status === 0) expect(Number(probe.stdout.trim())).toBe(1280);
  }, 60_000);
  test('a stopped conversion leaves no half file', async () => {
    const studio = tmp();
    const shelf = new Shelf(studio);
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=20', join(shelf.dir(), 'long.wav')]);
    const ctl = new AbortController();
    const p = shelf.convert(tools, 'long.wav', 'mp3', ctl.signal);
    ctl.abort();
    await expect(p).rejects.toThrow();
    expect(existsSync(join(shelf.dir(), 'long.mp3'))).toBe(false);
  });
});

describe('quick thoughts into a notes file', () => {
  const at = new Date(2026, 10, 28, 17, 40).getTime();
  test('file names are safe and always Markdown', () => {
    expect(notesFileName(undefined)).toBe('Quick notes.md');
    expect(notesFileName('Ideas')).toBe('Ideas.md');
    expect(notesFileName('../../x:y.txt')).toBe('xy.md');
    expect(notesFileName('   ')).toBe('Quick notes.md');
  });
  test('one heading a day, a time on each line', () => {
    expect(dayHeading(at)).toBe('## 2026-11-28');
    expect(noteEntry('Call Ana', at)).toBe('- 17:40 · Call Ana\n');
    expect(noteEntry('two\nlines', at)).toBe('- 17:40 · two\n  lines\n');
    const first = noteAppendText('', 'Call Ana', at);
    expect(first).toBe('## 2026-11-28\n\n- 17:40 · Call Ana\n');
    expect(noteAppendText(first, 'Buy milk', at)).toBe('- 17:40 · Buy milk\n');
    expect(noteAppendText(first, 'Next day', at + 86_400_000)).toContain('## 2026-11-29');
  });
  test('written to Lotus Studio/Notes, and over the core API', async () => {
    const studio = tmp();
    const { path } = appendNote(studio, 'First thought', undefined, at);
    appendNote(studio, 'Second thought', undefined, at);
    const text = readFileSync(path, 'utf8');
    expect(path).toBe(join(studio, 'Notes', 'Quick notes.md'));
    expect(text.startsWith('# Quick notes\n\n## 2026-11-28\n\n- 17:40 · First thought\n- 17:40 · Second thought\n')).toBe(true);
    expect(() => appendNote(studio, '   ')).toThrow();

    const db = openDb(join(tmp(), 'lotus.db'));
    const token = 'n'.repeat(40);
    const srv = startServer({ db, studio, token });
    stops.push(() => { srv.board.stop(); srv.builtins.shutdown(); srv.stop(true); });
    const r = await fetch(`http://127.0.0.1:${srv.port}/v1/rpc/notes_append`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'From the island', file: 'Ideas' }) });
    expect(r.ok).toBe(true);
    expect(readFileSync(join(studio, 'Notes', 'Ideas.md'), 'utf8')).toContain('· From the island');
  });
  test('where a thought goes', () => {
    expect(thoughtTarget('Call Ana', 'memory')).toEqual({ to: 'memory', text: 'Call Ana' });
    expect(thoughtTarget('task: call Ana', 'memory')).toEqual({ to: 'task', text: 'call Ana' });
    expect(thoughtTarget('TODO: x', 'notes')).toEqual({ to: 'task', text: 'x' });
    expect(thoughtTarget('note: idea', 'task')).toEqual({ to: 'notes', text: 'idea' });
    expect(thoughtTarget('remember: my bike is blue', 'task').to).toBe('memory');
    expect(keptMessage('notes', 'Ideas.md')).toBe('Added to “Ideas” in Lotus Studio/Notes.');
  });
});

describe('clipboard history', () => {
  test('passwords and keys are never kept; words, sentences and links are', () => {
    for (const s of ['Tr0ub4dor&3', 'sk-abc123XYZ987', 'ghp_A1b2C3d4E5f6G7h8', 'hunter2!', 'https://x.com/reset?token=abc123']) expect(looksSecret(s)).toBe(true);
    for (const s of ['hello', 'Lisbon', '1,234.50', 'This is a sentence.', 'https://lotus.app/docs', "O'Brien"]) expect(looksSecret(s)).toBe(false);
  });
  test('newest first, the same text moves up and keeps its pin, pinned ones survive trimming and clearing', () => {
    let l = addClip([], 'first copy', 1);
    l = addClip(l, 'second copy', 2);
    l = toggleClipPin(l, l[1].id);
    l = addClip(l, 'first copy', 3);
    expect(l.map((c) => c.text)).toEqual(['first copy', 'second copy']);
    expect(l[0].pinned).toBe(true);
    expect(addClip(l, 'Tr0ub4dor&3', 4)).toBe(l);
    let big = l;
    for (let i = 0; i < CLIP_HISTORY_MAX + 10; i++) big = addClip(big, `copy number ${i}`, 10 + i);
    expect(big.length).toBe(CLIP_HISTORY_MAX);
    expect(big.some((c) => c.text === 'first copy' && c.pinned)).toBe(true);
    expect(clearClips(big).map((c) => c.text)).toEqual(['first copy']);
    expect(removeClip(big, big[0].id).length).toBe(CLIP_HISTORY_MAX - 1);
  });
  test('search, ages and saved data', () => {
    const l = addClip(addClip(addClip([], 'Meeting at 3pm with Ana', 1), 'Grocery list: milk, eggs', 2), 'Ana sent the report', 3);
    expect(searchClips(l, 'ana').map((c) => c.text)).toEqual(['Ana sent the report', 'Meeting at 3pm with Ana']);
    expect(searchClips(l, 'ana report').length).toBe(1);
    expect(clipAge(0, 30_000)).toBe('just now');
    expect(clipAge(0, 5 * 60_000)).toBe('5 min');
    expect(clipAge(0, 26 * 3600_000)).toBe('yesterday');
    expect(parseClips(JSON.stringify(l)).length).toBe(3);
    expect(parseClips('{broken')).toEqual([]);
  });
});

describe('snippets and links', () => {
  test('a link opens, text is copied; names come by themselves', () => {
    expect(isLink('https://www.example.com/a')).toBe(true);
    expect(isLink('see https://x.com')).toBe(false);
    expect(snippetLabel('https://www.example.com/a')).toBe('example.com');
    expect(snippetLabel('Kind regards,\nFilipe')).toBe('Kind regards,');
    expect(snippetLabel('A very long sentence that keeps going on')).toBe('A very long sentence t…');
  });
  test('no duplicates, at most twelve, rename and remove', () => {
    let l = addSnippet([], 'My address, 1 Main St', undefined, 1);
    expect(addSnippet(l, 'My address, 1 Main St')).toBe(l);
    l = renameSnippet(l, l[0].id, 'Address');
    expect(l[0].label).toBe('Address');
    let many = l;
    for (let i = 0; i < 20; i++) many = addSnippet(many, `text ${i}`, undefined, 10 + i);
    expect(many.length).toBe(MAX_SNIPPETS);
    expect(removeSnippet(many, l[0].id).length).toBe(MAX_SNIPPETS - 1);
  });
});

describe('a notification when a long job ends', () => {
  test('only long jobs, only when you are not looking at Lotus', () => {
    expect(shouldNotify(0, 4 * 60_000, 3, false)).toBe(true);
    expect(shouldNotify(0, 2 * 60_000, 3, false)).toBe(false);
    expect(shouldNotify(0, 20 * 60_000, 3, true)).toBe(false);
    expect(shouldNotify(0, 20 * 60_000, 0, false)).toBe(false);
    expect(shouldNotify(undefined, 20 * 60_000, 1, false)).toBe(false);
  });
  test('what it says', () => {
    expect(doneNotice({ label: 'Working in api', kind: 'build', kicker: 'Codex' }, 12 * 60_000)).toEqual({ title: 'Codex finished', body: 'api · took 12 minutes' });
    expect(doneNotice({ label: 'Video export', kind: 'image', agent: 'Iris' }, 30_000).body).toBe('Video export · took under a minute');
  });
  test('finished lines, and coding sessions that went quiet', () => {
    const prev = new Map([['run-1', { id: 'run-1', kind: 'build' as const, label: 'Work' }], ['cc-s1', { id: 'cc-s1', kind: 'build' as const, label: 'Working in app', kicker: 'Claude Code' }], ['x', { id: 'x', kind: 'image' as const, label: 'Picture' }]]);
    const now = [{ id: 'run-1', kind: 'build' as const, label: 'Work', done: true }];
    expect(justFinished(prev, now).map((a) => a.id).sort()).toEqual(['cc-s1', 'run-1']);
  });
});

describe('now playing', () => {
  test('song position', () => {
    expect(songProgress(83_000, 225_000)).toEqual({ at: '1:23', length: '3:45', part: 83_000 / 225_000 });
    expect(songProgress(null, 225_000)).toBeNull();
    expect(songProgress(1000, 0)).toBeNull();
    expect(songProgress(999_999, 225_000)?.part).toBe(1);
  });
  test("music pauses for other apps' calls too", () => {
    expect(shouldPauseMusic({ voice: false, lotusCall: false, otherCall: true })).toBe(true);
    expect(shouldPauseMusic({ voice: false, lotusCall: false, otherCall: false })).toBe(false);
  });
});

describe('the island wiring', () => {
  const island = read('src/island/Island.tsx');
  const settings = read('src/components/modals/IslandSettingsPanel.tsx');
  test('new quick buttons', () => {
    for (const id of ['screen', 'translate', 'clips']) { expect(ACTIONS.some((a) => a.id === id)).toBe(true); expect(pinnable(id)).toBe(true); }
  });
  test('Quick translate, Ask about my screen, clipboard history, notifications', () => {
    expect(island).toContain("'island:translate'");
    expect(island).toContain("invokeNative<string | null>('copy_selection')");
    expect(island).toContain("rpc<{ png: string }>('screen_capture')");
    expect(island).toContain("invokeNative('island_hide')");
    expect(island).toContain('settings.screenAsk');
    expect(island).toContain("invokeNative('notify_done'");
    expect(island).toContain('st.clipHistory');
    // The copied-text peek still needs its own switch; the history alone doesn't show it.
    expect(island).toContain('st.clipboard && clipWorthShowing(c.text)');
    expect(island).toContain('clipboard: settings.enabled && (settings.clipboard || settings.clipHistory)');
  });
  test('shelf drag out, copy, stop and progress', () => {
    expect(island).toContain("invokeNative('shelf_drag'");
    expect(island).toContain("invokeNative('clip_set_files'");
    expect(island).toContain("rpc('shelf_cancel'");
    expect(read('core/src/server.ts')).toContain("broadcast({ type: 'shelf', name, to, progress: p })");
  });
  test('Codex in Settings and on the approval card; Ctrl+Alt+L registered', () => {
    expect(settings).toContain("'codex_hooks_install'");
    expect(settings).toContain('Ctrl + Alt + L');
    expect(read('src/island/ApprovalCard.tsx')).toContain('agentName(req.source)');
    const lib = read('src-tauri/src/lib.rs');
    expect(lib).toContain('Code::KeyL');
    expect(lib).toContain('hooks::codex_hooks_install');
    expect(lib).toContain('tauri_plugin_notification::init()');
    expect(read('src-tauri/src/hooks.rs')).toContain('POST /hook/codex');
  });
});

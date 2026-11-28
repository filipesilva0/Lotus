// 0.25: the island as a floating pill (white, black, frosted glass with real blur), the pin, the
// teleprompter (what Lotus says, line by line), lyrics (timed lyrics or Whisper), and calls.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOAT_GAP, islandLook, pillRadius } from '../../src/island/look';
import { cleanCaption, currentLine, keepRecent, timedLines, toLines, transcriptText, LINE_CHARS } from '../../src/island/teleprompter';
import { lyricLines, parseLrc } from '../../src/island/lrc';
import { loudness, nextWait, toFloat } from '../../src/island/liveRules';

const read = (f: string) => readFileSync(join(import.meta.dir, '../../src', f), 'utf8');

describe('the pill', () => {
  test('four colours; white is always white, black always black, whatever Lotus uses', () => {
    expect(islandLook(true, 'white').vars['--is-bg']).toBe('#ffffff');
    expect(islandLook(true, 'white').dark).toBe(false);
    expect(islandLook(false, 'black').vars['--is-bg']).toBe('#000');
    expect(islandLook(true, 'glass').glass).toBe(true);
    expect(islandLook(false, 'glass').dark).toBe(false);
  });
  test('the frosted glass lets the real blur show through (a lighter tint when Windows blurs)', () => {
    const tint = (bg: string) => Number(/rgba\(\d+,\d+,\d+,([\d.]+)\)$/.exec(bg)![1]);
    expect(tint(islandLook(false, 'glass', false, true).vars['--is-bg'])).toBeLessThan(tint(islandLook(false, 'glass', false, false).vars['--is-bg']));
    expect(tint(islandLook(true, 'glass', false, true).vars['--is-bg'])).toBeLessThan(tint(islandLook(true, 'glass', false, false).vars['--is-bg']));
  });
  test('never touches the top of the screen; round ends on the slim and peek states', () => {
    expect(FLOAT_GAP.top).toBeGreaterThan(0);
    expect(pillRadius(34)).toBe(17);
    expect(pillRadius(56)).toBe(28);
    expect(pillRadius(400)).toBe(32);
    const island = read('island/Island.tsx');
    expect(island).not.toContain('EAR');
    expect(island).not.toContain('NOTCH_H');
  });
  test('0.24.1: the real glass is cut to the pill, never a grey box around it', () => {
    const rust = readFileSync(join(import.meta.dir, '../../src-tauri/src/island.rs'), 'utf8');
    // Windows 11's Acrylic backdrop ignores the window's cut; the blur-behind accent respects it.
    expect(rust).not.toContain('.set_effects(');
    expect(rust).toContain('ACCENT_ENABLE_BLURBEHIND');
    expect(rust).toContain('shape::recut');
    expect(read('island/Island.tsx')).toMatch(/padX = wantGlass \? GLASS_PAD/);
  });
  test('the pin is on every open view, and × on a pinned island unpins it', () => {
    for (const f of ['island/Home.tsx', 'island/WorkView.tsx', 'island/Prompter.tsx']) expect(read(f)).toContain('PinBtn');
    expect(read('island/Island.tsx')).toMatch(/pinned\) setSettings\(saveIsland\(\{ pinned: false \}\)\)/);
  });
});

describe('the teleprompter', () => {
  test('cuts what Lotus says into short lines at sentence and clause ends', () => {
    const lines = toLines('Sure. The meeting moved to Thursday at three, and Ana will send the new link before lunch tomorrow, so nothing changes for you.');
    expect(lines[0]).toBe('Sure.');
    expect(lines.every((l) => l.length <= LINE_CHARS + 12)).toBe(true);
    expect(lines.join(' ')).toBe('Sure. The meeting moved to Thursday at three, and Ana will send the new link before lunch tomorrow, so nothing changes for you.');
    expect(toLines('')).toEqual([]);
  });
  test('times each line by its share of the letters, and follows the clock', () => {
    const l = timedLines(1, 'One two three four five six. Eight nine ten eleven twelve.', 1000, 4000);
    expect(l.length).toBe(2);
    expect(l[0].at).toBe(1000);
    expect(l[1].at).toBeGreaterThan(2500);
    expect(currentLine(l, 999)).toBe(-1);
    expect(currentLine(l, 1001)).toBe(0);
    expect(currentLine(l, 5000)).toBe(1);
  });
  test('keeps only recent lines', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ key: String(i), text: 'x', at: i, who: 'them' as const }));
    expect(keepRecent(many, 99, 40).length).toBe(41);
  });
  test('drops what Whisper makes up in music and silence', () => {
    expect(cleanCaption('[Music]')).toBe('');
    expect(cleanCaption('♪ ♪')).toBe('');
    expect(cleanCaption(' Thank you.')).toBe('');
    expect(cleanCaption('(upbeat music) I walked along the river')).toBe('I walked along the river');
    expect(cleanCaption('Can you hear me?')).toBe('Can you hear me?');
  });
  test('a transcript reads as turns', () => {
    const t = transcriptText([
      { key: 'a', text: 'Hi Ana.', at: 1, who: 'you' }, { key: 'b', text: 'Can you hear me?', at: 2, who: 'you' },
      { key: 'c', text: 'Yes, loud and clear.', at: 3, who: 'them' },
    ], 'Call in Zoom', 0);
    expect(t).toContain('You: Hi Ana. Can you hear me?\nThem: Yes, loud and clear.');
  });
});

describe('lyrics', () => {
  test('reads timed lyrics (LRC)', () => {
    const l = parseLrc('[ar:Someone]\n[00:12.50] First line\n[00:15.2]Second line\n[00:20.00]\n[01:02.345][01:30.000] Chorus');
    expect(l.map((x) => x.t)).toEqual([12500, 15200, 62345, 90000]);
    expect(l[0].text).toBe('First line');
    expect(l[3].text).toBe('Chorus');
  });
  test('lines line up with where the song is now', () => {
    const lines = lyricLines(parseLrc('[00:10.00]A\n[00:20.00]B'), 15_000, 100_000, 'song');
    expect(currentLine(lines, 100_000)).toBe(0);
    expect(currentLine(lines, 105_001)).toBe(1);
  });
});

describe('live captions', () => {
  test('16-bit sound → floats, loudness, silence', () => {
    const f = toFloat(new Int16Array([16384, -16384, 0, 0]).buffer);
    expect(f[0]).toBeCloseTo(0.5);
    expect(loudness(f)).toBeCloseTo(Math.sqrt(0.125));
    expect(loudness(new Float32Array(10))).toBe(0);
  });
  test('waits longer on a slow PC instead of falling behind', () => {
    expect(nextWait(4000, 1000)).toBe(4000);
    expect(nextWait(4000, 6000)).toBe(7500);
    expect(nextWait(4000, 60_000)).toBe(15_000);
  });
  test('the call question asks for consent and reminds you to tell the others', () => {
    const p = read('island/Prompter.tsx');
    expect(p).toContain('Tell everyone on the call first');
    expect(p).toContain('Not now');
  });
});

describe('0.24.2 island motion and text', () => {
  test('brief cuts at a word and drops quotes', async () => {
    const { brief } = await import('../../src/island/motion');
    expect(brief('All quiet')).toBe('All quiet');
    const b = brief('Generating “a red fox standing in deep fresh snow at dawn”', 30);
    expect(b.length).toBeLessThanOrEqual(30);
    expect(b.endsWith('…')).toBe(true);
    expect(b).not.toContain('“');
  });
  test('margins are concentric with the pill ends', async () => {
    const { concentric, innerRadius } = await import('../../src/island/motion');
    expect(concentric(34, 22)).toBe(6);
    expect(concentric(56, 32)).toBe(12);
    expect(innerRadius(32, 12)).toBe(20);
  });
  test('opening uses a spring, closing a fold, content eases in after the pill', async () => {
    const m = await import('../../src/island/motion');
    expect(m.SPRING.startsWith('linear(0')).toBe(true);
    expect(m.OPEN_MS).toBeGreaterThanOrEqual(400);
    expect(m.OPEN_MS).toBeLessThanOrEqual(600);
    expect(m.CLOSE_MS).toBeLessThan(m.OPEN_MS);
    expect(m.CONTENT_IN_DELAY_MS).toBeGreaterThan(0);
    const src = await Bun.file(new URL('../../src/island/Island.tsx', import.meta.url)).text();
    expect(src).toContain('island-morph-in');
    expect(src).not.toContain("'Speaking' :");
    const css = await Bun.file(new URL('../../src/index.css', import.meta.url)).text();
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.island-morph-in/);
  });
});

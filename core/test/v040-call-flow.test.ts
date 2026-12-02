import { describe, expect, test } from 'bun:test';
import { endOfTurnMs, pauseStart, pauseStep, PAUSE_MS, turnStart, turnStep } from '../../src/voice/turnRules';
import { bargeStart, BARGE_MS, DUCK_MS, shouldBargeIn } from '../../src/voice/bargeRules';

const read = (p: string) => Bun.file(new URL(p, import.meta.url)).text();

describe('0.40: how long Lotus waits follows what you said', () => {
  test('a question or finished sentence ends the turn sooner', () => {
    expect(endOfTurnMs('What time is it in Tokyo?')).toBeLessThan(500);
    expect(endOfTurnMs('Que horas são em Tóquio?')).toBeLessThan(500);
    expect(endOfTurnMs('Remind me to call my mum tomorrow.')).toBeLessThan(600);
  });
  test('a sentence left hanging waits longer', () => {
    for (const t of ['I want to go to the shop and', 'Quero ir à loja e', 'porque', 'so, um', 'Ich möchte, aber', 'Let me think…', 'First of all,'])
      expect(endOfTurnMs(t), t).toBeGreaterThanOrEqual(1400);
  });
  test('Whisper adding a full stop after a hanging word still waits', () => {
    expect(endOfTurnMs('I was thinking that.')).toBeGreaterThanOrEqual(1400);
    expect(endOfTurnMs('Then it should be fine.')).toBeLessThan(700);
  });
  test('nothing heard: the usual wait', () => { expect(endOfTurnMs('')).toBe(700); expect(endOfTurnMs('hello there')).toBe(700); });
});

describe('0.40: a short pause is reported once, and talking again after it too', () => {
  test('talk, pause, talk', () => {
    let turn = turnStart(), p = pauseStart();
    const events: string[] = [];
    const feed = (level: number, t: number) => {
      turn = turnStep(turn, level, t, 700).s;
      const r = pauseStep(p, turn, t); p = r.p;
      if (r.pause) events.push(`pause@${t.toFixed(2)}`);
      if (r.resumed) events.push(`resumed@${t.toFixed(2)}`);
    };
    for (let i = 0; i < 10; i++) feed(0.01, i * 0.05);         // room
    for (let i = 10; i < 30; i++) feed(0.4, i * 0.05);         // talking until 1.45 s
    for (let i = 30; i < 40; i++) feed(0.01, i * 0.05);        // quiet 0.5 s
    for (let i = 40; i < 50; i++) feed(0.4, i * 0.05);         // talking again
    expect(events.length).toBe(2);
    expect(events[0].startsWith('pause@')).toBe(true);
    const at = Number(events[0].split('@')[1]);
    expect(at).toBeGreaterThanOrEqual(1.5 + PAUSE_MS / 1000 - 0.06);
    expect(events[1]).toBe('resumed@2.00');
  });
});

describe('0.40: Lotus lowers its voice before it stops', () => {
  test('a short sound ducks and recovers; speech that goes on stops it', () => {
    let s = bargeStart();
    const ducks: boolean[] = [];
    let t = 0;
    const step = (mic: number) => { t += 0.05; const r = shouldBargeIn(s, mic, 0.3, t, true); s = r.s; ducks.push(r.duck); return r; };
    for (let i = 0; i < 20; i++) step(0.05);
    // A cough: 150 ms loud.
    for (let i = 0; i < 3; i++) step(0.9);
    expect(ducks.at(-1)).toBe(true);
    let stopped = false;
    for (let i = 0; i < 20; i++) stopped = step(0.05).stop || stopped;
    expect(stopped).toBe(false);
    expect(ducks.at(-1)).toBe(false);
    // Real speech.
    for (let i = 0; i < 10; i++) stopped = step(0.9).stop || stopped;
    expect(stopped).toBe(true);
    expect(DUCK_MS).toBeLessThan(BARGE_MS);
  });
});

describe('0.40: the call is wired for flow', () => {
  test('call.ts reads at the pause, warms the reply, ducks and hands the mic on', async () => {
    const c = await read('../../src/voice/call.ts');
    expect(c).toContain('onPause: (snapshot)');
    expect(c).toContain('warmReply(recent, text)');
    expect(c).toContain('watchForBargeIn((rec) => { pendingRec = rec; pendingFresh = false; interrupt(); }, duckPlayback)');
    expect(c).toContain('watch.handOff()');
    const v = await read('../../src/voice/voice.ts');
    expect(v).toContain('turnStart(!!o.resume && !o.resumeFresh)');
    const a = await read('../../src/lib/audio.ts');
    expect(a).toContain('async snapshot(): Promise<Blob>');
  });
});

// 0.43: make videos from the Video page, and plan them in Chat first.
//   1. Chat's video plan: the ```video block is found, cleaned and kept in range; loose JSON too.
//   2. When the video instructions go with a message, and what they say about this computer.
//   3. The Create form: what is missing, the brief Work runs (planned scenes used as they are).
//   4. A video being made: its status from the Work job, and which file is the finished video.

import { describe, expect, test } from 'bun:test';
import { parseVideoProposal, resolveVideo, videoInstructions, wantsVideo } from '../../src/chat/videoProposal';
import { parseImageProposal } from '../../src/chat/imageProposal';
import { blankForm, briefFor, defaultKind, formFromProposal, makeStatus, missingFiles, pickResult, type Make } from '../../src/video/create';
import { cleanScenes, videoRequest, videoSummary } from '../../src/work/videoBrief';

const PLAN = `Here is a plan for your Short:

1. Morning light through a window
2. The stretch, slowly
3. A smile at the end

\`\`\`video
{"title":"Morning stretch","about":"A calm morning stretch routine by a window, soft warm light","kind":"film","seconds":20,"shape":"9:16","quality":"draft","voice":"Alba",
 "scenes":[{"say":"Start your day slowly.","show":"Sunlight through a window, a yoga mat"},{"say":"Reach up, and breathe.","show":"A woman stretches her arms up, slow push in"},{"say":"You're ready.","show":"She smiles, the camera pulls back"}],
 "why":"Tall for Shorts, filmed for real motion, a draft first because it is slow."}
\`\`\``;

describe('chat video plan', () => {
  test('the block becomes a plan and leaves the text', () => {
    const r = parseVideoProposal(PLAN);
    expect(r.problem).toBeNull();
    expect(r.pending).toBe(false);
    expect(r.text).not.toContain('```');
    expect(r.text).toContain('3. A smile at the end');
    const p = r.proposal!;
    expect(p.title).toBe('Morning stretch');
    expect(p.kind).toBe('film');
    expect(p.shape).toBe('9:16');
    expect(p.seconds).toBe(20);
    expect(p.quality).toBe('draft');
    expect(p.voice).toBe('Alba');
    expect(p.scenes).toHaveLength(3);
    expect(p.scenes[1]).toEqual({ say: 'Reach up, and breathe.', show: 'A woman stretches her arms up, slow push in' });
  });

  test('values out of range are kept in range, and words become shapes and kinds', () => {
    const p = resolveVideo({ about: 'a fox', seconds: 400, shape: 'vertical', kind: 'pictures that move', scenes: ['1. Hello', '- there', ''] }).proposal!;
    expect(p.seconds).toBe(60);
    expect(p.shape).toBe('9:16');
    expect(p.kind).toBe('pictures');
    expect(p.scenes).toEqual([{ say: 'Hello' }, { say: 'there' }]);
    expect(resolveVideo({ scenes: [{ line: 'a' }, { text: 'b' }, { say: 'c' }, { say: 'd' }] }).proposal!.seconds).toBe(20);
    expect(resolveVideo({ title: 'x' }).proposal).toBeNull();
  });

  test('while streaming, the card waits; broken JSON says so', () => {
    expect(parseVideoProposal('Plan:\n```video\n{"title":"a","scenes":[').pending).toBe(true);
    expect(parseVideoProposal('Plan:\n```video\n{"title": a, scenes: [}\n```').problem).toMatch(/could not read/);
  });

  test('a plan is not taken for an image, and image blocks are left alone', () => {
    const rest = parseVideoProposal(PLAN).text;
    expect(parseImageProposal(rest).proposal).toBeNull();
    const img = 'A fox.\n```image\n{"prompt":"a red fox in snow","aspect":"16:9"}\n```';
    expect(parseVideoProposal(img).proposal).toBeNull();
    expect(parseImageProposal(parseVideoProposal(img).text).proposal?.prompt).toBe('a red fox in snow');
  });
});

describe('when Chat plans videos', () => {
  test('video words, or a plan in the last reply', () => {
    expect(wantsVideo('make me a short video about my bakery')).toBe(true);
    expect(wantsVideo('can you plan a TikTok?')).toBe(true);
    expect(wantsVideo('make scene 2 longer', PLAN)).toBe(true);
    expect(wantsVideo('what is the capital of France?')).toBe(false);
  });

  test('the instructions say what this card can do', () => {
    const can = videoInstructions({ film: { model: 'Wan 2.2 TI2V 5B', ready: false, minutesFor30s: 40 }, voices: ['Alba', 'Kokoro Heart'] });
    expect(can).toContain('the language "video"');
    expect(can).toMatch(/Wan 2\.2 TI2V 5B \(not downloaded yet/);
    expect(can).toMatch(/about 40 minutes for 30 seconds/);
    expect(can).toContain('"Alba"');
    expect(can).toMatch(/never claim the video was made/);
    const cant = videoInstructions({ film: null, voices: [] });
    expect(cant).toMatch(/can't film AI footage/);
    expect(cant).toMatch(/No voice is ready/);
  });
});

describe('the Create form', () => {
  test('what is missing first', () => {
    expect(missingFiles({ ...blankForm(), kind: 'idea' })).toMatch(/about first/);
    expect(missingFiles({ ...blankForm(), kind: 'idea', about: 'a fox' })).toBeNull();
    expect(missingFiles({ ...blankForm(), kind: 'idea', scenes: [{ say: 'Hello' }] })).toBeNull();
    expect(missingFiles({ ...blankForm(), kind: 'narrate' })).toMatch(/video/);
    expect(missingFiles({ ...blankForm(), kind: 'animate' })).toMatch(/picture/);
    expect(missingFiles({ ...blankForm(), kind: 'pictures', about: 'x' })).toMatch(/pictures/);
    expect(missingFiles({ ...blankForm(), kind: 'animate', files: ['cup.png'] })).toBeNull();
  });

  test('filming is the default only on a card that can', () => {
    expect(defaultKind(true)).toBe('film');
    expect(defaultKind(false)).toBe('idea');
  });

  test('a plan from Chat fills the form; filming falls back to pictures; the voice is matched by name', () => {
    const p = parseVideoProposal(PLAN).proposal!;
    const voices = [{ id: 'kokoro:af_heart', name: 'Kokoro Heart' }, { id: 'mine:alba', name: 'Alba' }];
    const f = formFromProposal(p, { canFilm: true, voices });
    expect(f).toMatchObject({ kind: 'film', shape: '9:16', seconds: 20, quality: 'draft', voice: 'mine:alba' });
    expect(f.scenes).toHaveLength(3);
    expect(formFromProposal(p, { canFilm: false, voices: [] })).toMatchObject({ kind: 'idea', voice: 'auto' });
  });

  test('planned scenes go to Work as they are, and show in the message the user sees', () => {
    const f = formFromProposal(parseVideoProposal(PLAN).proposal!, { canFilm: true, voices: [] });
    const b = briefFor(f, [], null);
    expect(b).toMatchObject({ mode: 'idea', footage: 'ai', quality: 'draft', shape: '9:16', seconds: 20 });
    const req = videoRequest(b);
    expect(req).toMatch(/I already planned the 3 scenes/);
    expect(req).toContain('1. Voice: "Start your day slowly." Shows: Sunlight through a window, a yoga mat');
    expect(req).not.toMatch(/Write a script of about/);
    expect(req).toMatch(/video\.generate/);
    const shown = videoSummary(b);
    expect(shown).toMatch(/The plan, 3 scenes:/);
    expect(shown).toContain('2. Voice: "Reach up, and breathe."');
    // Without a plan Lotus writes the script, as before.
    expect(videoRequest(briefFor({ ...blankForm(), about: 'a fox' }, [], null))).toMatch(/Write a script of about 6 short lines/);
  });

  test('a picture with "Film it with AI" is the character; other kinds pass their files', () => {
    const film = briefFor({ ...blankForm(), kind: 'film', about: 'a fox in the snow', who: 'the fox mascot' }, [], null, 'fox.png');
    expect(film).toMatchObject({ character: 'fox.png', who: 'the fox mascot', files: [] });
    const pics = briefFor({ ...blankForm(), kind: 'pictures', about: 'our clinic' }, ['a.png', 'b.png'], { id: 'v', name: 'V' });
    expect(pics).toMatchObject({ mode: 'pictures', files: ['a.png', 'b.png'], footage: 'stills', voice: { id: 'v', name: 'V' } });
    expect(pics.character).toBeUndefined();
    const anim = briefFor({ ...blankForm(), kind: 'animate', about: 'steam', loop: true, scenes: [{ say: 'ignored' }] }, ['cup.png'], null);
    expect(anim).toMatchObject({ mode: 'animate', loop: true, gif: false, seconds: undefined, scenes: undefined });
  });

  test('scenes are cleaned', () => {
    expect(cleanScenes(['Scene 1: Hello', { voiceover: 'Hi', shot: 'a dog' }, { say: '', show: '' }, 42])).toEqual([{ say: 'Hello' }, { say: 'Hi', show: 'a dog' }, { say: '42' }]);
    expect(cleanScenes(Array.from({ length: 40 }, (_, i) => `line ${i}`))).toHaveLength(30);
    expect(cleanScenes('nope')).toEqual([]);
  });
});

describe('a video being made', () => {
  const m: Make = { workId: 'w1', title: 'Fox', kind: 'film', shape: '16:9', started: Date.now(), inputs: ['fox.png'] };
  const step = (label: string, status: 'running' | 'done' | 'waiting', extra: Record<string, unknown> = {}) => ({ id: label, runId: 'r', tool: 't', label, args: {}, status, started: 0, ...extra });
  const item = (reply: Record<string, unknown>) => ({ messages: [{ role: 'user' as const, content: 'go' }, { role: 'assistant' as const, content: '', ...reply }] });

  test('starting, running, waiting for an OK, finishing', () => {
    expect(makeStatus(m, { messages: [{ role: 'user', content: 'go' }] }, true).state).toBe('starting');
    const run = makeStatus(m, item({ pending: true, steps: [step('Write script.md', 'done'), step('Film 3 AI shots', 'running', { detail: 'Filming clip 1 of 3 · 40%' })] }), true);
    expect(run.state).toBe('running');
    expect(run.now).toBe('Filming clip 1 of 3 · 40%');
    expect(run.steps.filter((s) => s.status === 'done')).toHaveLength(1);
    const ask = makeStatus(m, item({ pending: true, steps: [step('Run a command', 'waiting', { ask: 'Allow this?' })] }), true);
    expect(ask.state).toBe('waiting');
    expect(ask.ask?.ask).toBe('Allow this?');
    expect(makeStatus(m, item({ ended: 1, content: 'Done: video.mp4' }), false).state).toBe('finishing');
  });

  test('stopped, failed, gone, and already landed', () => {
    expect(makeStatus(m, item({ ended: 1, stopped: true }), false).state).toBe('stopped');
    expect(makeStatus(m, item({ ended: 1, interrupted: true }), false).state).toBe('stopped');
    expect(makeStatus(m, item({ ended: 1, error: 'Out of memory' }), false)).toMatchObject({ state: 'failed', error: 'Out of memory' });
    expect(makeStatus({ ...m, started: Date.now() - 60_000 }, undefined, false).state).toBe('stopped');
    expect(makeStatus({ ...m, state: 'done', file: 'video.mp4' }, undefined, false).state).toBe('done');
  });

  test('the finished video is the newest whole video, not a single shot or an input', () => {
    const files = [
      { file: 'shot1.mp4', kind: 'video', updated: 5 }, { file: 'shot2.mp4', kind: 'video', updated: 6 },
      { file: 'video.mp4', kind: 'video', updated: 7 }, { file: 'voiceover.wav', kind: 'audio', updated: 8 }, { file: 'trip.mp4', kind: 'video', updated: 9 },
    ];
    expect(pickResult(files, ['trip.mp4'])).toBe('video.mp4');
    expect(pickResult(files.slice(0, 2))).toBe('shot2.mp4');
    expect(pickResult([{ file: 'script.md', kind: 'text', updated: 1 }])).toBeNull();
  });
});

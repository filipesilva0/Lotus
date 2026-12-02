// 0.38 (critique #7): "Film it with AI" showed the tool recipe as the user's own message and asked twice.
import { describe, expect, test } from 'bun:test';
import { videoRequest, videoSummary, type VideoBrief } from '../../src/work/videoBrief';
import { PLAN_RULE } from '../src/agent/loop';

const film: VideoBrief = { mode: 'idea', files: [], brief: 'A paper boat sails down a rainy city gutter', voice: null, shape: '9:16', seconds: 15, footage: 'ai', quality: 'draft' };

describe('the Video page talks like a person', () => {
  test('the person sees their idea and choices; the model gets the recipe', () => {
    const shown = videoSummary(film);
    expect(shown).toBe('Make a 15-second narrated video, tall (9:16).\nA paper boat sails down a rainy city gutter\nFilmed by AI (quick draft first). Voice: Lotus picks one.');
    expect(shown).not.toMatch(/voice\.list|video\.|\.mp4/);
    expect(videoRequest(film)).toMatch(/video\.generate/);
    expect(videoSummary({ ...film, mode: 'narrate', files: ['trip.mp4'], voice: { id: 'v1', name: 'Alba' }, original: 'mute' })).toBe('Add a voiceover to trip.mp4.\nA paper boat sails down a rainy city gutter\nVoice: Alba. Original video: mute its sound.');
    expect(videoSummary({ ...film, mode: 'animate', files: ['cat.png'], brief: '', loop: true, seconds: 4 })).toBe('Bring cat.png to life.\ntall (9:16), 4 seconds, loops smoothly, quick draft.');
  });
  test('one approval: the plan OK is the go-ahead, and plans use plain words', () => {
    expect(videoRequest(film)).not.toMatch(/tell me before you start/);
    expect(PLAN_RULE).toMatch(/never tool names/);
  });
});

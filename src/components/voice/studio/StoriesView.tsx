// Stories (0.8.2): write a script ("Ana: Hello!"), give each speaker a voice, make every line, then
// arrange lines on four tracks (overlaps allowed), play them together and export one WAV.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmtDuration } from '../../../services/voicebox';
import { ProGate } from '../../pro/TryPro';
import { ArrowDown, ArrowUp, Download, FileText, ListPlus, Music, Play, RefreshCw, Sparkles, Square, Trash2, Wand2, X } from 'lucide-react';
import { Banner, Btn, Checkbox, Empty, IconBtn, Segmented, Select, TextArea, TextInput, cx } from '../../common/ui';
import { SliderField } from '../../common/Pane';
import { ClipAudio } from './parts';
import { deleteMedia, loadMedia, saveMedia } from '../../../lib/core';
import { uid } from '../../../lib/persist';
import { downloadBlob } from '../../../lib/audio';
import { mixStory, playTogether } from '../../../voice/render';
import { Story, StoryItem, cleanModelText, layoutStory, parseScript, scriptSpeakers, storyLength } from '../../../voice/studio';
import { castVoices, parseCast, storyPrompt } from '../../../voice/studio2';
import { llm } from '../../../services/llm';
import { hasLiveSettings, liveSettings } from '../../../lib/liveSettings';
import { kv } from '../../../lib/store';
import { Studio, speakWith } from '../../../voice/useStudio';
import { offerUndo } from '../../common/Alerts';
import { putBack, takeOut } from '../../../lib/undoList';

const TRACKS = 4;
/** Tracks are lettered (A–D) so they never share numbers with the story's lines (0.20). */
const trackName = (t: number) => String.fromCharCode(65 + t);
const SAMPLE = 'Narrator: It was a quiet night in the village.\nAna: Did you hear that?\nLeo: Just the wind. Go back to sleep.\nNarrator: But it was not the wind.';
const SAMPLE_TEXT = 'The lighthouse keeper had not seen a ship in eleven years. Every evening he climbed the hundred and twelve steps anyway, lit the lamp, and wrote one line in the logbook: nothing on the horizon.\n\nThen, on a grey Tuesday in March, a light answered his.\n\nIt blinked three times, paused, and blinked three times again. He knew that signal. He had taught it to someone, a long time ago.';
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25];
type By = 'line' | 'paragraph';

export const newStory = (): Story => ({ id: uid('story'), name: 'Untitled Story', items: [], gap: 0.4, created: Date.now(), updated: Date.now() });

const StoriesViewInner: React.FC<{ studio: Studio; storyId: string | null; onStory: (id: string) => void }> = ({ studio, storyId, onStory }) => {
  const story = studio.stories.find((s) => s.id === storyId) ?? null;
  const [script, setScript] = useState('');
  const [by, setByRaw] = useState<By>(() => (kv.getItem('lotus.voice.storyBy') as By) || 'paragraph');
  const setBy = (b: By) => { setByRaw(b); kv.setItem('lotus.voice.storyBy', b); };
  const textFile = useRef<HTMLInputElement>(null);
  const [cast, setCast] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);
  // 0.32: the chat model writes the script and Lotus casts the voices; a music track goes under it.
  const [idea, setIdea] = useState('');
  const [ideaLen, setIdeaLen] = useState<'short' | 'medium' | 'long'>('short');
  const [writing, setWriting] = useState<AbortController | null>(null);
  const musicFile = useRef<HTMLInputElement>(null);
  useEffect(() => { setScript(''); setSel(null); stopRef.current?.(); }, [storyId]);

  const ready = studio.options.filter((o) => o.ready);
  const fallback = studio.voice?.id ?? ready[0]?.id ?? '';
  const speakers = useMemo(() => scriptSpeakers(script, by), [script, by]);
  const writeIt = async () => {
    const model = hasLiveSettings() ? liveSettings().selectedModel : '';
    if (!model) { setErr('Writing a story needs a chat model. Pick or get one in Chat first.'); return; }
    const ctrl = new AbortController();
    setWriting(ctrl); setErr(null);
    try {
      const r = await llm.chatOnce([{ role: 'user', content: storyPrompt({ idea, speakers: 2, length: ideaLen }) }], { model, temperature: 0.8, signal: ctrl.signal });
      const { cast: genders, script: body } = parseCast(cleanModelText(r.content));
      if (!body.trim()) throw new Error('The chat model returned an empty story. Try again, or pick another model in Chat.');
      setBy('line');
      setScript(body);
      const who = scriptSpeakers(body, 'line');
      setCast(castVoices(who, genders, studio.options, { narrator: studio.voice?.id }));
    } catch (e) { if (!ctrl.signal.aborted) setErr((e as Error).message); }
    finally { setWriting(null); }
  };
  // Every new speaker gets a different voice to start with.
  useEffect(() => {
    setCast((c) => { const n = { ...c }; speakers.forEach((s, i) => { if (!n[s]) n[s] = ready[(i + 1) % Math.max(1, ready.length)]?.id ?? fallback; }); return n; });
  }, [speakers.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!story) return <Empty className="h-full" icon={<ListPlus />} title="No story open" body="Stories mix several voices into one audio file: dialogues, audiobooks, ads. Press New Story to start." action={<Btn variant="primary" onClick={() => { const s = newStory(); studio.saveStories((l) => [s, ...l]); onStory(s.id); }}>New Story</Btn>} />;

  const save = (fn: (s: Story) => Story) => studio.saveStories((l) => l.map((x) => (x.id === story.id ? { ...fn(x), updated: Date.now() } : x)));
  const patchItem = (id: string, p: Partial<StoryItem>) => save((s) => ({ ...s, items: s.items.map((it) => (it.id === id ? { ...it, ...p } : it)) }));
  const nameOf = (vid: string) => studio.options.find((o) => o.id === vid)?.name ?? 'Missing voice';
  const layout = layoutStory(story);
  const length = storyLength(story);
  const missing = story.items.filter((it) => !it.clip);

  const addLines = () => {
    const lines = parseScript(script, cast, fallback, by);
    if (!lines.length) return;
    save((s) => ({ ...s, name: s.items.length || s.name !== 'Untitled Story' ? s.name : lines[0].text.slice(0, 40).replace(/[.,;:!?…]+$/, '').trim() || s.name, items: [...s.items, ...lines.map((l): StoryItem => ({ id: uid('line'), voice: l.voice, text: l.text, track: 0, start: null, gain: 1 }))] }));
    setScript('');
  };

  const make = async (it: StoryItem) => {
    const v = studio.options.find((o) => o.id === it.voice);
    if (!v?.ready) throw new Error(`“${it.text.slice(0, 30)}…”: ${v?.why ?? 'its voice is missing. Pick another.'}`);
    const r = await speakWith(v, it.text, it.speed && it.speed !== 1 && !studio.models.find((m) => m.id === v.model)?.clones ? { speed: it.speed } : undefined);
    if (it.clip) void deleteMedia(it.clip).catch(() => undefined);
    patchItem(it.id, { clip: r.path, duration: r.seconds });
  };
  const makeAll = async (only?: StoryItem[]) => {
    setErr(null);
    const list = only ?? missing;
    try { for (let i = 0; i < list.length; i++) { setBusy(`Making line ${i + 1} of ${list.length}…`); await make(list[i]); } }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const parts = async () => {
    const cur = studio.stories.find((s) => s.id === story.id) ?? story;
    const lay = layoutStory(cur);
    return Promise.all(cur.items.filter((it) => it.clip).map(async (it) => ({ blob: await loadMedia(it.clip!), start: lay.find((l) => l.id === it.id)!.start, gain: it.gain })));
  };
  const bed = async () => {
    const m = (studio.stories.find((s) => s.id === story.id) ?? story).music;
    if (!m) return null;
    try { return { blob: await loadMedia(m.path), gain: m.gain, duck: m.duck, loop: m.loop }; } catch { return null; }
  };
  const addMusic = async (f?: File) => {
    if (!f) return;
    setErr(null);
    try { const saved = await saveMedia(f, `music-${f.name}`); if (story.music) void deleteMedia(story.music.path).catch(() => undefined); save((s) => ({ ...s, music: { path: saved.path, name: f.name, gain: 0.35, duck: true, loop: true } })); }
    catch (e) { setErr((e as Error).message); }
  };
  const play = async () => {
    if (playing) { stopRef.current?.(); return; }
    setPlaying(true);
    stopRef.current = playTogether(await parts(), () => { setPlaying(false); stopRef.current = null; }, 0, await bed());
  };
  const exportWav = async () => {
    setErr(null); setBusy('Mixing…');
    try { const wav = await mixStory(await parts(), await bed()); await saveMedia(wav, story.name); downloadBlob(wav, `${story.name.replace(/[^\w\- ]+/g, '').trim() || 'story'}.wav`); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const move = (i: number, d: -1 | 1) => save((s) => { const items = [...s.items]; const j = i + d; if (j < 0 || j >= items.length) return s; [items[i], items[j]] = [items[j], items[i]]; return { ...s, items }; });
  // Undo puts the line back; its audio is only deleted once the Undo note has gone.
  const removeLine = (it: StoryItem) => {
    const { index } = takeOut(story.items, it.id);
    save((s) => ({ ...s, items: takeOut(s.items, it.id).rest }));
    offerUndo('Line deleted', () => save((s) => ({ ...s, items: putBack(s.items, it, index) })), () => { if (it.clip) void deleteMedia(it.clip).catch(() => undefined); });
  };
  const scale = Math.max(length, 1);

  return (
    <div className="max-w-[860px] mx-auto px-6 py-6 space-y-5">
      <div className="flex items-center gap-2">
        <input value={story.name} onChange={(e) => save((s) => ({ ...s, name: e.target.value }))} aria-label="Story name" className="flex-1 min-w-0 bg-transparent text-[18px] font-semibold focus:outline-none rounded-[6px] focus-visible:shadow-[0_0_0_2px_var(--color-accent-fill)]" />
        <span className="text-[12px] tabular-nums text-[var(--color-text-muted)]">{story.items.length} line{story.items.length === 1 ? '' : 's'} · {fmtDuration(length)}</span>
        {missing.length > 0 && <Btn loading={!!busy} icon={<Wand2 className="w-3.5 h-3.5" />} onClick={() => void makeAll()}>Make {missing.length === story.items.length ? 'All' : `${missing.length} Missing`}</Btn>}
        <Btn variant="primary" disabled={!story.items.some((i) => i.clip)} icon={playing ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />} onClick={() => void play()}>{playing ? 'Stop' : 'Play'}</Btn>
        <IconBtn label="Export as WAV (also saved in Lotus Studio/Audio)" disabled={!story.items.some((i) => i.clip) || !!busy} onClick={() => void exportWav()}><Download className="w-4 h-4" /></IconBtn>
      </div>
      {busy && <p role="status" className="text-[12px] text-[var(--color-text-muted)]">{busy}</p>}
      {err && <Banner tone="error">{err}</Banner>}

      {/* Timeline: one row per track, each line a block at its place. */}
      {story.items.length > 0 && (
        <div className="rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] p-2" aria-label="Timeline">
          {Array.from({ length: TRACKS }, (_, t) => (
            <div key={t} className="relative h-8 my-1 rounded-[6px] bg-[var(--hover)]">
              <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[12px] text-[var(--color-text-muted)] pointer-events-none" aria-label={`Track ${trackName(t)}`}>{trackName(t)}</span>
              <div className="absolute inset-y-0 left-6 right-1">
              {layout.filter((l) => l.track === t).map((l) => {
                const it = story.items.find((x) => x.id === l.id)!;
                return (
                  <button key={l.id} type="button" onClick={() => setSel(l.id)} title={`${nameOf(it.voice)}: ${it.text}`}
                    style={{ left: `${(l.start / scale) * 100}%`, width: `max(6px, ${((l.end - l.start || 0.5) / scale) * 100}%)` }}
                    className={cx('absolute top-1 bottom-1 rounded-[5px] px-1.5 text-[12px] text-left truncate', it.clip ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--pressed)] text-[var(--color-text-muted)]', sel === l.id && 'ring-2 ring-[var(--color-text-main)]')}>
                    {nameOf(it.voice)}
                  </button>
                );
              })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 0.32: music track */}
      <section aria-label="Music" className="rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] p-3">
        <input ref={musicFile} type="file" accept="audio/*" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { void addMusic(e.target.files?.[0]); e.target.value = ''; }} />
        {story.music ? (
          <div className="flex flex-wrap items-center gap-3">
            <Music className="w-4 h-4 text-[var(--color-accent-fill)] shrink-0" />
            <span className="text-[13px] font-medium truncate max-w-[220px]" title={story.music.name}>{story.music.name}</span>
            <div className="w-[170px]"><SliderField label="Music volume" value={story.music.gain} min={0} max={1} step={0.05} onChange={(g) => save((s) => ({ ...s, music: s.music && { ...s.music, gain: g } }))} format={(g) => `${Math.round(g * 100)}%`} /></div>
            <Checkbox checked={story.music.duck} onChange={(v) => save((s) => ({ ...s, music: s.music && { ...s.music, duck: v } }))} label="Quieter while someone talks" />
            <Checkbox checked={story.music.loop} onChange={(v) => save((s) => ({ ...s, music: s.music && { ...s.music, loop: v } }))} label="Repeat to the end" />
            <span className="flex-1" />
            <IconBtn label="Remove the music" onClick={() => { const m = story.music; save((s) => ({ ...s, music: undefined })); if (m) offerUndo('Music removed', () => save((s) => ({ ...s, music: m })), () => void deleteMedia(m.path).catch(() => undefined)); }}><X className="w-3.5 h-3.5" /></IconBtn>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Music className="w-4 h-4 text-[var(--color-text-muted)] shrink-0" />
            <p className="flex-1 text-[12px] text-[var(--color-text-muted)]">Add music under the voices: it repeats to the end, gets quieter while someone talks and fades out. Use music you have the right to use.</p>
            <Btn size="sm" icon={<Music className="w-3 h-3" />} onClick={() => musicFile.current?.click()}>Add Music</Btn>
          </div>
        )}
      </section>

      {/* Lines */}
      <ol className="space-y-2">
        {story.items.map((it, i) => (
          <li key={it.id} id={`line-${it.id}`} className={cx('rounded-[12px] p-3 shadow-[0_0_0_0.5px_var(--sep)]', sel === it.id ? 'bg-[var(--hover)]' : 'bg-[var(--color-bg-card)]')} onClick={() => setSel(it.id)}>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-[12px] tabular-nums text-[var(--color-text-muted)] w-12 shrink-0">Line {i + 1}</span>
              <div className="w-[200px]"><Select aria-label="Voice for this line" value={it.voice} onChange={(e) => patchItem(it.id, { voice: e.target.value, clip: undefined, duration: undefined })}>{studio.options.map((o) => <option key={o.id} value={o.id} disabled={!o.ready}>{o.name}</option>)}</Select></div>
              <div className="w-[90px]"><Select aria-label="Track" value={it.track} onChange={(e) => patchItem(it.id, { track: Number(e.target.value) })}>{Array.from({ length: TRACKS }, (_, t) => <option key={t} value={t}>Track {trackName(t)}</option>)}</Select></div>
              <div className="w-[82px]"><Select aria-label="Speed for this line" value={it.speed ?? 1} onChange={(e) => patchItem(it.id, { speed: Number(e.target.value), clip: undefined, duration: undefined })}>{SPEEDS.map((x) => <option key={x} value={x}>{x === 1 ? 'Normal' : `${x}×`}</option>)}</Select></div>
              <label className="text-[12px] text-[var(--color-text-muted)] inline-flex items-center gap-1">Start
                <input type="number" min={0} step={0.1} value={it.start ?? ''} placeholder="auto" onChange={(e) => patchItem(it.id, { start: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })}
                  className="w-16 h-7 px-1.5 rounded-[6px] bg-[var(--hover)] text-[12px] text-[var(--color-text-main)] focus:outline-none" aria-label="Start time in seconds (empty: after the previous line)" />s</label>
              <span className="flex-1" />
              <IconBtn label="Move up" className="!w-7 !h-7" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="w-3.5 h-3.5" /></IconBtn>
              <IconBtn label="Move down" className="!w-7 !h-7" disabled={i === story.items.length - 1} onClick={() => move(i, 1)}><ArrowDown className="w-3.5 h-3.5" /></IconBtn>
              <IconBtn label={it.clip ? 'Make again' : 'Make this line'} className="!w-7 !h-7" disabled={!!busy} onClick={() => void makeAll([it])}><RefreshCw className="w-3.5 h-3.5" /></IconBtn>
              <IconBtn label="Delete line" className="!w-7 !h-7 hover:!text-[var(--c-red)]" onClick={() => removeLine(it)}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
            </div>
            <textarea value={it.text} rows={1} onChange={(e) => patchItem(it.id, { text: e.target.value, clip: undefined, duration: undefined })} aria-label="Line text"
              className="w-full resize-none bg-transparent text-[14px] leading-relaxed focus:outline-none" />
            {it.clip && <div className="mt-1 grid grid-cols-[1fr_160px] gap-3 items-center"><ClipAudio path={it.clip} /><SliderField label="Volume" value={it.gain} min={0} max={2} step={0.05} onChange={(g) => patchItem(it.id, { gain: g })} format={(g) => `${Math.round(g * 100)}%`} /></div>}
          </li>
        ))}
      </ol>

      {/* Script → lines */}
      <section aria-label="Add lines" className="rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] p-3 space-y-3">
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold flex-1">Add Lines</h3>
          <Segmented label="How to split the text" value={by} onChange={setBy} options={[{ id: 'paragraph', label: 'Whole Text' }, { id: 'line', label: 'Script' }]} />
          <input ref={textFile} type="file" accept=".txt,.md,text/plain,text/markdown" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setScript(await f.text()); e.target.value = ''; }} />
          <Btn size="sm" variant="ghost" icon={<FileText className="w-3.5 h-3.5" />} onClick={() => textFile.current?.click()}>Open Text</Btn>
          {!script && <Btn size="sm" variant="ghost" onClick={() => setScript(by === 'paragraph' ? SAMPLE_TEXT : SAMPLE)}>Use an Example</Btn>}
        </div>
        <div className="p-2.5 rounded-[10px] bg-[var(--hover)] space-y-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[var(--color-accent-fill)] shrink-0" />
            <TextInput value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Or let the AI write it: “two friends find a map in the attic”" aria-label="Story idea" onKeyDown={(e) => { if (e.key === 'Enter' && idea.trim() && !writing) void writeIt(); }} />
            <div className="w-[110px] shrink-0"><Select aria-label="Story length" value={ideaLen} onChange={(e) => setIdeaLen(e.target.value as 'short' | 'medium' | 'long')}><option value="short">Short</option><option value="medium">Medium</option><option value="long">Long</option></Select></div>
            {writing ? <Btn size="sm" icon={<Square className="w-3 h-3" fill="currentColor" />} onClick={() => writing.abort()}>Stop</Btn>
              : <Btn size="sm" variant="primary" disabled={!idea.trim()} icon={<Wand2 className="w-3 h-3" />} onClick={() => void writeIt()}>Write It</Btn>}
          </div>
          {writing && <p role="status" className="text-[12px] text-[var(--color-text-muted)]">The chat model is writing the script; Lotus then gives each character a different voice.</p>}
        </div>
        <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">{by === 'paragraph'
          ? 'Paste a whole text, a chapter or an article: every paragraph becomes its own line, ready to give its own voice, speed, track and volume. A paragraph that starts with “Name:” switches the speaker.'
          : 'One line per sentence. Start a line with a name to change who speaks.'}</p>
        <TextArea rows={by === 'paragraph' ? 8 : 4} value={script} onChange={(e) => setScript(e.target.value)} aria-label={by === 'paragraph' ? 'Text' : 'Script'}
          placeholder={by === 'paragraph' ? 'Paste or type the whole text here. Leave an empty line between paragraphs.' : 'Ana: Hello!\nLeo: Hi, Ana.'} />
        {speakers.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            {speakers.map((s) => (
              <label key={s} className="flex items-center gap-2 text-[13px]"><span className="w-24 truncate font-medium">{s}</span>
                <Select aria-label={`Voice for ${s}`} value={cast[s] ?? fallback} onChange={(e) => setCast((c) => ({ ...c, [s]: e.target.value }))}>{studio.options.map((o) => <option key={o.id} value={o.id} disabled={!o.ready}>{o.name}</option>)}</Select>
              </label>
            ))}
          </div>
        )}
        <div className="flex items-center gap-3">
          <Btn variant="primary" disabled={!script.trim() || !fallback} icon={<ListPlus className="w-3.5 h-3.5" />} onClick={addLines}>Add {parseScript(script, cast, fallback, by).length || ''} Lines</Btn>
          <div className="w-[200px]"><SliderField label="Pause between lines" value={story.gap} min={0} max={2} step={0.1} onChange={(g) => save((s) => ({ ...s, gap: g }))} format={(g) => `${g.toFixed(1)} s`} /></div>
        </div>
      </section>
    </div>
  );
};


/** 0.18.0: multi-voice Stories with export are Lotus Pro (unlocked until Pro launches). */
export const StoriesView: React.FC<{ studio: Studio; storyId: string | null; onStory: (id: string) => void }> = (p) => <ProGate feature="stories" className="m-6"><StoriesViewInner {...p} /></ProGate>;

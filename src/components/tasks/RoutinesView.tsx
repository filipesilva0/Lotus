import React, { useMemo, useState } from 'react';
import { AlarmClock, AlertCircle, Check, Loader2, Play, Plus, Trash2 } from 'lucide-react';
import { Routine, routines as store } from '../../tasks/store';
import { cronFromPreset, describeCron, nextRun, validateCron } from '../../tasks/cron';
import { MarkdownLite } from '../../lib/markdownLite';
import { InspectorPane, MenuItem, PaneBar, Popover, Section, SidebarPane } from '../common/Pane';
import { Toggle } from '../common/Toggle';
import { Banner, Btn, Checkbox, IconBtn, Label, Segmented, Select, TextArea, TextInput, cx } from '../common/ui';

type Preset = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Example = { id: string; name: string; blurb: string; prompt: string; schedule: string; action: Routine['action']; web: boolean; downloads?: boolean };
// 0.34: ready-made routines. The downloads clean-up reads the Downloads folder (and never deletes).
const EXAMPLES: Example[] = [
  { id: 'news', name: 'Morning news brief', blurb: 'Weekdays at 7:45: the most important news of the last day, with links.', prompt: 'Give me a short morning brief of the most important news from the last 24 hours: world, tech and AI. Five to eight items, one or two lines each, with links. End with one thing worth reading in full.', schedule: '45 7 * * 1-5', action: 'log', web: true },
  { id: 'downloads', name: 'Weekly downloads clean-up', blurb: 'Sundays at 18:00: what in Downloads looks safe to delete, and how much space that frees. Nothing is deleted.', prompt: 'Look through my Downloads folder with your file tools. List the files older than 30 days, grouped as installers, archives, pictures, videos, documents and other, with their sizes. Say which look safe to delete (installers and archives you already used, duplicates like "file (1).pdf") and how much space that would free in total. Do not delete or move anything.', schedule: '0 18 * * 0', action: 'card', web: false, downloads: true },
  { id: 'plan', name: 'Plan my day', blurb: 'Weekdays at 8:30: a short plan from your task board.', prompt: 'Look at my task board with your tools. Write a short plan for today: the three most important things (due soon or high priority first), what Lotus can do for me, and anything waiting for my review.', schedule: '30 8 * * 1-5', action: 'card', web: false },
  { id: 'week', name: 'Friday week review', blurb: 'Fridays at 17:00: a checklist to look back at the week.', prompt: 'Write a short checklist to help me review my week: what went well, what slipped, and three priorities for next week. Use my task board for what was done this week.', schedule: '0 17 * * 5', action: 'card', web: false },
];

async function downloadsFolder(): Promise<string | null> {
  try { const { downloadDir } = await import('@tauri-apps/api/path'); return await downloadDir(); } catch { return null; }
}

const fmt = (t?: number) => (t ? new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

const firstLine = (t: string) => t.replace(/[#*_>`]/g, '').split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 140) ?? '';
const secs = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);

/** 0.34: a clearer history: how many worked, the usual time, a first line for each run, problems first on demand. */
export function runStats(runs: Routine['runs']): { ok: number; bad: number; typicalMs: number | null } {
  const ok = runs.filter((r) => r.ok);
  const ms = ok.map((r) => r.ms).sort((a, b) => a - b);
  return { ok: ok.length, bad: runs.length - ok.length, typicalMs: ms.length ? ms[Math.floor(ms.length / 2)] : null };
}

const Editor: React.FC<{ r: Routine; onShowRuns?: (r: Routine) => void }> = ({ r, onShowRuns }) => {
  const [onlyBad, setOnlyBad] = useState(false);
  const stats = runStats(r.runs);
  const shown = onlyBad ? r.runs.filter((x) => !x.ok) : r.runs;
  const [name, setName] = useState(r.name);
  const [prompt, setPrompt] = useState(r.prompt);
  const [cron, setCron] = useState(r.schedule);
  const [preset, setPreset] = useState<Preset>('custom');
  const [time, setTime] = useState('09:00');
  const [weekday, setWeekday] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(0);
  const cronErr = validateCron(cron);
  const upcoming = useMemo(() => {
    if (cronErr) return [];
    const out: Date[] = []; let d = new Date();
    for (let i = 0; i < 3; i++) { const n = nextRun(cron, d); if (!n) break; out.push(n); d = n; }
    return out;
  }, [cron, cronErr]);

  const applyPreset = (p: Preset, t = time, w = weekday) => {
    setPreset(p);
    if (p !== 'custom') setCron(cronFromPreset(p, t, w));
  };
  const save = () => {
    const e = store.update(r.id, { name: name.trim() || r.name, prompt: prompt.trim(), schedule: cron.trim() });
    setErr(e);
  };
  const dirty = name !== r.name || prompt !== r.prompt || cron !== r.schedule;

  return (
    <InspectorPane label="Routine" className="!w-auto flex-1 !border-l-0" pinned>
      <PaneBar>
        <AlarmClock className="w-4 h-4 text-[var(--color-accent-vibrant)]" aria-hidden="true" />
        <span className="text-[13px] font-semibold flex-1 truncate">{r.name}</span>
        <Toggle size="sm" checked={r.enabled} onChange={(v) => store.update(r.id, { enabled: v })} ariaLabel={r.enabled ? 'Routine on' : 'Routine off'} />
        <Btn size="sm" icon={r.running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} disabled={r.running} onClick={() => store.run(r.id)}>Run Now</Btn>
        <IconBtn label="Delete routine" className="hover:!text-[var(--c-red)] focus-visible:!text-[var(--c-red)]" onClick={() => store.removeWithUndo(r.id)}><Trash2 className="w-4 h-4" /></IconBtn>
      </PaneBar>
      {/* 0.20: the editor is a centred column, so a wide window doesn't leave its right half empty. */}
      <div className="flex-1 overflow-y-auto"><div className="w-full max-w-[760px] mx-auto">
        <Section title="What to do">
          <Label>Name</Label>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} aria-label="Routine name" className="mb-2.5" />
          <Label>Instructions for Lotus</Label>
          <TextArea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="Instructions" placeholder="For example: summarise the newest Ollama release notes and say whether I should update." />
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <div><Label>Then</Label>
              <Select aria-label="What to do with the result" value={r.action} onChange={(e) => store.update(r.id, { action: e.target.value as Routine['action'] })}>
                <option value="log">Keep the answer here</option>
                <option value="card">Post it to the board (Review)</option>
                <option value="task">Add a task for Lotus to work through</option>
              </Select></div>
            <div className="flex flex-col justify-end gap-1.5 pb-0.5">
              <Checkbox checked={r.web} onChange={(v) => store.update(r.id, { web: v })} label="Search the web first" />
              <Checkbox checked={r.catchUp} onChange={(v) => store.update(r.id, { catchUp: v })} label="Catch up if missed" />
            </div>
          </div>
        </Section>
        <Section title="When" hint="Routines run while Lotus is open, including when it is hidden in the tray. Times are this computer’s local time.">
          <Segmented<Preset> label="Schedule" value={preset} onChange={(p) => applyPreset(p)} className="flex-wrap"
            options={[{ id: 'hourly', label: 'Hourly' }, { id: 'daily', label: 'Daily' }, { id: 'weekdays', label: 'Weekdays' }, { id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' }, { id: 'custom', label: 'Cron' }]} />
          {preset !== 'custom' && (
            <div className="mt-2 flex gap-2">
              <TextInput type="time" aria-label="Time" value={time} onChange={(e) => { setTime(e.target.value); applyPreset(preset, e.target.value); }} className="!w-[120px]" />
              {preset === 'weekly' && <span className="w-[160px]"><Select aria-label="Weekday" value={weekday} onChange={(e) => { const w = Number(e.target.value); setWeekday(w); applyPreset(preset, time, w); }}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</Select></span>}
            </div>
          )}
          <div className="mt-2"><Label hint={cronErr ? '' : describeCron(cron)}>Cron expression</Label>
            <TextInput value={cron} onChange={(e) => { setCron(e.target.value); setPreset('custom'); }} aria-label="Cron expression" className="font-mono" aria-invalid={!!cronErr} /></div>
          {cronErr ? <p className="mt-1 text-[12px] text-[var(--c-red)]">{cronErr}</p>
            : <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Next: {upcoming.map((d) => fmt(d.getTime())).join(' · ') || 'never'}</p>}
        </Section>
        {err && <div className="px-4 pt-3"><Banner tone="error">{err}</Banner></div>}
        <div className="px-4 py-3 flex justify-end"><Btn variant="primary" disabled={!dirty || !!cronErr || !prompt.trim()} onClick={save}>Save Changes</Btn></div>
        <Section title={`History${r.runs.length ? ` · ${stats.ok} worked${stats.bad ? `, ${stats.bad} didn’t` : ''}${stats.typicalMs !== null ? ` · usually ${secs(stats.typicalMs)}` : ''}` : ''}`}
          action={<div className="flex gap-1">{stats.bad > 0 && <Btn size="sm" variant="ghost" onClick={() => setOnlyBad(!onlyBad)}>{onlyBad ? 'Show All' : 'Only Problems'}</Btn>}{onShowRuns && r.runs.some((x) => x.runId) && <Btn size="sm" variant="ghost" onClick={() => onShowRuns(r)}>Steps in Activity</Btn>}</div>}>
          {!r.runs.length && <p className="text-[13px] text-[var(--color-text-muted)]">No runs yet. Next run: {fmt(r.enabled ? r.nextRun : undefined)}.</p>}
          {r.runs.length > 0 && <p className="mb-2 text-[12px] text-[var(--color-text-muted)]">Next run: {fmt(r.enabled ? r.nextRun : undefined)}{r.catchUp ? ' · catches up if missed' : ''}</p>}
          <ul className="space-y-1.5">
            {shown.map((run) => {
              const i = r.runs.indexOf(run);
              return (
                <li key={run.at} className="rounded-[8px] bg-[var(--hover)]">
                  <button type="button" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} className="w-full flex items-center gap-2 px-2.5 h-8 text-[12px] text-left">
                    {run.ok ? <Check className="w-3.5 h-3.5 shrink-0 text-[var(--c-green)]" /> : <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--c-red)]" />}
                    <span className="font-medium shrink-0">{fmt(run.at)}</span>
                    <span className={cx('truncate flex-1', run.ok ? 'text-[var(--color-text-muted)]' : 'text-[var(--c-red)]')}>{firstLine(run.output)}</span>
                    <span className="text-[var(--color-text-muted)] shrink-0">{secs(run.ms)}</span>
                  </button>
                  {open === i && (
                    <div className={cx('px-3 pb-2.5 text-[13px] leading-relaxed', !run.ok && 'text-[var(--c-red)]')}>
                      <MarkdownLite text={run.output} onDark={false} />
                      {!run.ok && <div className="mt-2"><Btn size="sm" icon={<Play className="w-3.5 h-3.5" />} disabled={r.running} onClick={() => store.run(r.id)}>Try Again</Btn></div>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      </div></div>
    </InspectorPane>
  );
};

export const RoutinesView: React.FC<{ list: Routine[]; onShowRuns?: (r: Routine) => void }> = ({ list, onShowRuns }) => {
  const [sel, setSel] = useState<string | null>(list[0]?.id ?? null);
  const cur = list.find((r) => r.id === sel) ?? list[0];
  const add = async (ex?: Example) => {
    const folders = ex?.downloads ? [await downloadsFolder()].filter((f): f is string => !!f) : undefined;
    const r = store.add(ex ? { name: ex.name, prompt: ex.prompt, schedule: ex.schedule, action: ex.action, web: ex.web, ...(folders?.length ? { folders } : {}) } : { name: 'New routine', prompt: '', schedule: '0 9 * * *', action: 'log', web: false });
    if (typeof r !== 'string') setSel(r.id);
  };
  return (
    <div className="flex-1 min-h-0 flex">
      <SidebarPane label="On a schedule">
        <PaneBar>
          <span className="text-[13px] font-semibold flex-1">On a schedule</span>
          {list.length > 0 && (
            <Popover align="right" className="!w-[300px] !max-h-[420px]" trigger={(_o, t) => <Btn size="sm" variant="ghost" onClick={t}>Ready-Made</Btn>}>
              {(close) => EXAMPLES.map((e) => (
                <MenuItem key={e.id} onClick={() => { void add(e); close(); }}>
                  <span className="flex flex-col"><span className="font-medium">{e.name}</span><span className="text-[12px] text-[var(--color-text-muted)] whitespace-normal">{e.blurb}</span></span>
                </MenuItem>
              ))}
            </Popover>
          )}
          <IconBtn label="New routine" onClick={() => void add()}><Plus className="w-4 h-4" /></IconBtn>
        </PaneBar>
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {list.map((r) => (
            <button key={r.id} type="button" onClick={() => setSel(r.id)} aria-current={cur?.id === r.id ? 'true' : undefined}
              className={cx('w-full text-left px-2.5 py-2 rounded-[8px]', cur?.id === r.id ? 'bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)]' : 'hover:bg-[var(--hover)]')}>
              <span className="flex items-center gap-1.5">
                <span className={cx('w-1.5 h-1.5 rounded-full shrink-0', r.enabled ? 'bg-[var(--c-green)]' : 'bg-[var(--color-text-muted)] opacity-50')} aria-hidden="true" />
                <span className="text-[13px] font-medium truncate flex-1">{r.name}</span>
                {r.running && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-accent-vibrant)]" aria-label="Running" />}
              </span>
              <span className="block pl-3 text-[12px] text-[var(--color-text-muted)] truncate">{r.enabled ? describeCron(r.schedule) : 'Off'}</span>
              {r.runs[0] && <span className={cx('block pl-3 text-[12px] truncate', r.runs[0].ok ? 'text-[var(--color-text-muted)] opacity-80' : 'text-[var(--c-red)]')}>Last: {fmt(r.runs[0].at)} · {r.runs[0].ok ? 'worked' : 'didn’t work'}</span>}
            </button>
          ))}
          {!list.length && <p className="px-2 py-3 text-[12px] text-[var(--color-text-muted)]">No routines yet.</p>}
        </div>
      </SidebarPane>
      {cur ? <Editor key={cur.id} r={cur} onShowRuns={onShowRuns} /> : (
        <div className="flex-1 overflow-y-auto"><div className="max-w-[820px] mx-auto px-6 py-8">
          <div className="text-center mb-5">
            <AlarmClock className="w-6 h-6 mx-auto text-[var(--color-accent-vibrant)]" aria-hidden="true" />
            <h2 className="mt-2 text-[17px] font-semibold">Scheduled routines</h2>
            <p className="mt-1 text-[13px] text-[var(--color-text-muted)] max-w-[520px] mx-auto">Lotus can run instructions on a schedule with your model: a morning brief, a weekly clean-up, a task it then works through. They run while Lotus is open.</p>
            <div className="mt-3"><Btn variant="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => void add()}>New Routine</Btn></div>
          </div>
          <p className="text-[12px] font-semibold text-[var(--color-text-muted)] mb-2">Ready-made</p>
          <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(230px,1fr))]">
            {EXAMPLES.map((e) => (
              <button key={e.id} type="button" onClick={() => void add(e)} className="text-left rounded-[10px] p-3 bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] hover:bg-[var(--hover)]">
                <span className="block text-[13px] font-semibold">{e.name}</span>
                <span className="block mt-1 text-[12px] text-[var(--color-text-muted)] leading-snug">{e.blurb}</span>
              </button>
            ))}
          </div>
        </div></div>
      )}
    </div>
  );
};

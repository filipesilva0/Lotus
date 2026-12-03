import React, { useMemo, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, Check, FolderOpen, Loader2, Play, Plus, Square, Trash2, Workflow, X } from 'lucide-react';
import {
  IDEAS, STEPS, TRIGGERS, checkAutomation, describeSteps, describeTrigger, fromIdea, stepId,
  type AutoStep, type Automation, type AutomationRun, type FileFormat, type FileKind, type StepKind, type TriggerKind,
} from '../../tasks/automations';
import { automations as store, useAutomations } from '../../tasks/automationStore';
import { describeCron, validateCron } from '../../tasks/cron';
import { MarkdownLite } from '../../lib/markdownLite';
import { revealPath } from '../../lib/open';
import { isTauri } from '../../lib/http';
import { InspectorPane, MenuItem, PaneBar, Popover, Section, SidebarPane } from '../common/Pane';
import { Toggle } from '../common/Toggle';
import { Banner, Btn, Checkbox, Empty, IconBtn, Label, Select, TextArea, TextInput, cx } from '../common/ui';

type Draft = Omit<Automation, 'id' | 'created'> & { id?: string; created?: number };

const fmt = (t?: number) => (t ? new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const secs = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);
const base = (p: string) => p.replace(/\\/g, '/').split('/').pop() ?? p;

async function pickFolder(title: string): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const p = await open({ title, directory: true, multiple: false });
  return typeof p === 'string' ? p : null;
}

const FolderField: React.FC<{ value?: string; onChange: (v: string) => void; label: string; placeholder?: string }> = ({ value, onChange, label, placeholder }) => (
  <div className="flex gap-2">
    <TextInput value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder={placeholder ?? 'C:\\Users\\you\\Documents\\Voice notes'} className="flex-1 font-mono !text-[12px]" />
    {isTauri && <Btn icon={<FolderOpen className="w-3.5 h-3.5" />} onClick={() => void pickFolder(label).then((p) => p && onChange(p))}>Choose…</Btn>}
  </div>
);

const StepCard: React.FC<{ s: AutoStep; i: number; n: number; onChange: (p: Partial<AutoStep>) => void; onMove: (d: -1 | 1) => void; onRemove: () => void; triggerFile: boolean }> = ({ s, i, n, onChange, onMove, onRemove, triggerFile }) => {
  const hint = STEPS.find((x) => x.kind === s.kind)?.hint;
  return (
    <li className="rounded-[10px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] p-3">
      <div className="flex items-center gap-2">
        <span className="w-5 h-5 rounded-full bg-[var(--hover)] text-[12px] font-semibold inline-flex items-center justify-center tabular-nums" aria-hidden="true">{i + 1}</span>
        <span className="w-[220px]"><Select aria-label={`Step ${i + 1}`} value={s.kind} onChange={(e) => onChange({ kind: e.target.value as StepKind })}>{STEPS.map((x) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</Select></span>
        <span className="flex-1" />
        <IconBtn label="Move up" disabled={i === 0} onClick={() => onMove(-1)}><ArrowUp className="w-3.5 h-3.5" /></IconBtn>
        <IconBtn label="Move down" disabled={i === n - 1} onClick={() => onMove(1)}><ArrowDown className="w-3.5 h-3.5" /></IconBtn>
        <IconBtn label="Remove step" className="hover:!text-[var(--c-red)]" onClick={onRemove}><X className="w-3.5 h-3.5" /></IconBtn>
      </div>
      {hint && <p className="mt-1.5 pl-7 text-[12px] text-[var(--color-text-muted)]">{hint}</p>}
      <div className="pl-7">
        {s.kind === 'ask' && (
          <div className="mt-2 space-y-2">
            <TextArea rows={3} value={s.prompt ?? ''} onChange={(e) => onChange({ prompt: e.target.value })} aria-label="What the AI should do" placeholder="Sum this up in five bullet points, then list any to-dos." />
            <p className="text-[12px] text-[var(--color-text-muted)]">The text from the step before is added at the end. Use {'{text}'} to put it somewhere else, {'{file}'} for the file’s name, {'{date}'} for today.</p>
            <div className="flex gap-4 flex-wrap">
              <Checkbox checked={!!s.tools} onChange={(v) => onChange({ tools: v })} label="Let it use tools (files, tasks, memory)" />
              <Checkbox checked={!!s.web} onChange={(v) => onChange({ web: v })} label="Search the web" />
            </div>
          </div>
        )}
        {s.kind === 'make_file' && (
          <div className="mt-2 grid grid-cols-[160px_1fr] gap-2">
            <div><Label>Type</Label><Select aria-label="File type" value={s.format ?? 'md'} onChange={(e) => onChange({ format: e.target.value as FileFormat })}>
              <option value="md">Markdown (.md)</option><option value="txt">Plain text (.txt)</option><option value="docx">Word (.docx)</option><option value="pptx">PowerPoint (.pptx)</option><option value="xlsx">Excel (.xlsx)</option>
            </Select></div>
            <div><Label>Name</Label><TextInput value={s.name ?? ''} onChange={(e) => onChange({ name: e.target.value })} aria-label="File name" placeholder={triggerFile ? '{name} summary' : 'Notes {date}'} /></div>
            <div className="col-span-2"><Label hint="Empty: Lotus Studio → Automations">Save in</Label><FolderField value={s.folder} onChange={(v) => onChange({ folder: v })} label="Folder to save in" placeholder="Lotus Studio → Automations" /></div>
          </div>
        )}
        {s.kind === 'remove_bg' && <div className="mt-2"><Label hint="Empty: Lotus Studio → Automations">Save in</Label><FolderField value={s.folder} onChange={(v) => onChange({ folder: v })} label="Folder to save in" placeholder="Lotus Studio → Automations" /></div>}
        {s.kind === 'move' && <div className="mt-2"><Label>Move to</Label><FolderField value={s.folder} onChange={(v) => onChange({ folder: v })} label="Folder to move it to" placeholder="C:\Users\you\Documents\Done" /></div>}
        {(s.kind === 'card' || s.kind === 'notify' || s.kind === 'phone') && (
          <div className="mt-2"><Label hint="Optional">{s.kind === 'card' ? 'Card title' : 'Message'}</Label>
            <TextInput value={s.prompt ?? ''} onChange={(e) => onChange({ prompt: e.target.value })} aria-label={s.kind === 'card' ? 'Card title' : 'Message'} placeholder={s.kind === 'card' ? 'Review · {event}' : 'Empty: the result so far'} /></div>
        )}
      </div>
    </li>
  );
};

const RunRow: React.FC<{ r: AutomationRun; open: boolean; onToggle: () => void }> = ({ r, open, onToggle }) => (
  <li className="rounded-[8px] bg-[var(--hover)]">
    <button type="button" onClick={onToggle} aria-expanded={open} className="w-full flex items-center gap-2 px-2.5 h-8 text-[12px] text-left">
      {r.running ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-accent-vibrant)]" /> : r.ok ? <Check className="w-3.5 h-3.5 text-[var(--c-green)]" /> : <AlertCircle className="w-3.5 h-3.5 text-[var(--c-red)]" />}
      <span className="font-medium shrink-0">{fmt(r.at)}</span>
      <span className="text-[var(--color-text-muted)] truncate flex-1">{r.event}</span>
      {!r.running && <span className="text-[var(--color-text-muted)] shrink-0">{secs(r.ms)}</span>}
    </button>
    {open && (
      <div className="px-3 pb-2.5 space-y-2">
        <ol className="space-y-0.5">
          {r.steps.map((s, i) => (
            <li key={i} className="flex gap-2 text-[12px]">
              {s.ok ? <Check className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--c-green)]" /> : <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--c-red)]" />}
              <span><span className="font-medium">{s.label}</span> · <span className={s.ok ? 'text-[var(--color-text-muted)]' : 'text-[var(--c-red)]'}>{s.detail}</span></span>
            </li>
          ))}
        </ol>
        {r.files.length > 0 && <div className="flex gap-1.5 flex-wrap">{r.files.map((f) => <Btn key={f} size="sm" icon={<FolderOpen className="w-3.5 h-3.5" />} disabled={!isTauri} onClick={() => void revealPath(f).catch(() => undefined)}>{base(f)}</Btn>)}</div>}
        {r.ok && r.output && <div className="text-[13px] leading-relaxed max-h-[320px] overflow-y-auto"><MarkdownLite text={r.output} onDark={false} /></div>}
      </div>
    )}
  </li>
);

const Editor: React.FC<{ start: Draft; runs: AutomationRun[]; onSaved: (a: Automation) => void; onGone: () => void }> = ({ start, runs, onSaved, onGone }) => {
  const [d, setD] = useState<Draft>(start);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(0);
  const saved = !!start.id;
  const dirty = !saved || JSON.stringify({ ...d, problem: undefined, lastRun: undefined }) !== JSON.stringify({ ...start, problem: undefined, lastRun: undefined });
  const problem = checkAutomation(d);
  const t = d.trigger;
  const running = runs.some((r) => r.running);
  const setT = (p: Partial<typeof t>) => setD({ ...d, trigger: { ...t, ...p } });
  const setStep = (i: number, p: Partial<AutoStep>) => setD({ ...d, steps: d.steps.map((s, k) => (k === i ? { ...s, ...p } : s)) });
  const move = (i: number, dir: -1 | 1) => { const s = [...d.steps]; [s[i], s[i + dir]] = [s[i + dir], s[i]]; setD({ ...d, steps: s }); };
  const save = async () => { const r = await store.save(d); if (typeof r === 'string') setErr(r); else { setErr(null); onSaved(r); } };
  const stats = useMemo(() => ({ ok: runs.filter((r) => !r.running && r.ok).length, bad: runs.filter((r) => !r.running && !r.ok).length }), [runs]);
  const cronErr = t.kind === 'schedule' ? validateCron(t.schedule ?? '') : null;
  const fileTrigger = t.kind === 'folder';

  return (
    <InspectorPane label="Automation" className="!w-auto flex-1 !border-l-0" pinned>
      <PaneBar>
        <Workflow className="w-4 h-4 text-[var(--color-accent-vibrant)]" aria-hidden="true" />
        <span className="text-[13px] font-semibold flex-1 truncate">{d.name || 'New automation'}</span>
        {saved && <Toggle size="sm" checked={d.enabled} onChange={(v) => { setD({ ...d, enabled: v }); void store.save({ ...start, enabled: v }).then((r) => { if (typeof r === 'string') { setErr(r); setD((x) => ({ ...x, enabled: false })); } }); }} ariaLabel={d.enabled ? 'Automation on' : 'Automation off'} />}
        {saved && (running
          ? <Btn size="sm" icon={<Square className="w-3.5 h-3.5" />} onClick={() => store.stop(start.id!)}>Stop</Btn>
          : <Btn size="sm" icon={<Play className="w-3.5 h-3.5" />} disabled={dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => void store.run(start.id!).then((e) => setNote(e))}>Run Now</Btn>)}
        {saved && <IconBtn label="Delete automation" className="hover:!text-[var(--c-red)] focus-visible:!text-[var(--c-red)]" onClick={() => { void store.remove(start.id!); onGone(); }}><Trash2 className="w-4 h-4" /></IconBtn>}
      </PaneBar>
      <div className="flex-1 overflow-y-auto"><div className="w-full max-w-[760px] mx-auto">
        {start.problem && <div className="px-4 pt-3"><Banner tone="warn">{start.problem}</Banner></div>}
        {note && <div className="px-4 pt-3"><Banner tone="info" action={<Btn size="sm" onClick={() => setNote(null)}>OK</Btn>}>{note}</Banner></div>}
        <Section title="Name">
          <TextInput value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} aria-label="Automation name" placeholder="Transcribe my voice memos" />
        </Section>
        <Section title="When" hint={TRIGGERS.find((x) => x.kind === t.kind)?.hint}>
          <Select aria-label="What starts it" value={t.kind} onChange={(e) => setD({ ...d, trigger: { kind: e.target.value as TriggerKind, folder: t.folder, files: t.files, schedule: t.schedule ?? '0 9 * * 1-5' } })}>
            {/* 0.41: things on a schedule live in "On a schedule"; an automation that already uses one keeps it. */}
            {TRIGGERS.filter((x) => x.kind !== 'schedule' || t.kind === 'schedule').map((x) => <option key={x.kind} value={x.kind}>{x.label}</option>)}
          </Select>
          {(t.kind === 'folder' || t.kind === 'git_commit') && (
            <div className="mt-2.5"><Label>{t.kind === 'folder' ? 'Folder to watch' : 'Git project folder'}</Label><FolderField value={t.folder} onChange={(v) => setT({ folder: v })} label={t.kind === 'folder' ? 'Folder to watch' : 'Git project folder'} placeholder={t.kind === 'folder' ? undefined : 'C:\\Users\\you\\code\\my-app'} /></div>
          )}
          {t.kind === 'folder' && (
            <div className="mt-2.5 w-[220px]"><Label>Which files</Label><Select aria-label="Which files" value={t.files ?? 'any'} onChange={(e) => setT({ files: e.target.value as FileKind })}>
              <option value="any">Any file</option><option value="audio">Recordings (audio)</option><option value="video">Videos</option><option value="picture">Pictures</option><option value="document">Documents</option>
            </Select></div>
          )}
          {t.kind === 'schedule' && (
            <div className="mt-2.5"><Label hint={cronErr ? '' : describeCron(t.schedule ?? '')}>Cron expression</Label>
              <TextInput value={t.schedule ?? ''} onChange={(e) => setT({ schedule: e.target.value })} aria-label="Cron expression" className="font-mono" aria-invalid={!!cronErr} />
              {cronErr && <p className="mt-1 text-[12px] text-[var(--c-red)]">{cronErr}</p>}
              <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Minute, hour, day, month, weekday. “0 9 * * 1-5” is 9:00 on weekdays.</p></div>
          )}
          {t.kind === 'task_done' && <div className="mt-2.5"><Label hint="Optional">Only tasks with the label</Label><TextInput value={t.label ?? ''} onChange={(e) => setT({ label: e.target.value })} aria-label="Task label" placeholder="Any task" /></div>}
          {t.kind === 'phone' && <div className="mt-2.5 w-[260px]"><Label>Word</Label><TextInput value={t.word ?? ''} onChange={(e) => setT({ word: e.target.value })} aria-label="Phone word" placeholder="note" /><p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Send “{t.word || 'note'} buy milk” and “buy milk” is the text.</p></div>}
          {t.kind === 'app' && <p className="mt-2 text-[12px] text-[var(--color-text-muted)] font-mono">POST http://127.0.0.1:11470/v1/automations/run {'{ "name": "'}{d.name || '…'}{'", "text": "…" }'}</p>}
        </Section>
        <Section title="Then" hint="Each step gets what the one before made: some text, and maybe a file.">
          <ol className="space-y-2">
            {d.steps.map((s, i) => <StepCard key={s.id} s={s} i={i} n={d.steps.length} triggerFile={fileTrigger} onChange={(p) => setStep(i, p)} onMove={(dir) => move(i, dir)} onRemove={() => setD({ ...d, steps: d.steps.filter((_, k) => k !== i) })} />)}
          </ol>
          <div className="mt-2">
            <Popover trigger={(_o, tg) => <Btn icon={<Plus className="w-3.5 h-3.5" />} onClick={tg} disabled={d.steps.length >= 12}>Add Step</Btn>} className="!w-[340px] !max-h-[420px]">
              {(close) => STEPS.map((x) => (
                <MenuItem key={x.kind} onClick={() => { setD({ ...d, steps: [...d.steps, { id: stepId(), kind: x.kind, ...(x.kind === 'make_file' ? { format: 'md' as const } : {}) }] }); close(); }}>
                  <span className="flex flex-col"><span className="font-medium">{x.label}</span><span className="text-[12px] text-[var(--color-text-muted)] whitespace-normal">{x.hint}</span></span>
                </MenuItem>
              ))}
            </Popover>
          </div>
        </Section>
        {err && <div className="px-4 pt-1"><Banner tone="error">{err}</Banner></div>}
        <div className="px-4 py-3 flex items-center justify-end gap-3">
          {problem && <span className="text-[12px] text-[var(--color-text-muted)]">{problem}</span>}
          <Btn variant="primary" disabled={!dirty || !!problem} onClick={() => void save()}>{saved ? 'Save Changes' : 'Save Automation'}</Btn>
        </div>
        {saved && (
          <Section title={`History${runs.length ? ` · ${stats.ok} worked${stats.bad ? `, ${stats.bad} didn’t` : ''}` : ''}`}>
            {!runs.length && <p className="text-[13px] text-[var(--color-text-muted)]">{d.enabled ? 'Not run yet. It runs when: ' + describeTrigger(start.trigger).toLowerCase() + '.' : 'Switched off.'}</p>}
            <ul className="space-y-1.5">{runs.map((r, i) => <RunRow key={r.id} r={r} open={open === i} onToggle={() => setOpen(open === i ? null : i)} />)}</ul>
          </Section>
        )}
      </div></div>
    </InspectorPane>
  );
};

const Ideas: React.FC<{ onPick: (d: Draft) => void; className?: string }> = ({ onPick, className }) => (
  <div className={cx('grid gap-2 grid-cols-[repeat(auto-fill,minmax(230px,1fr))]', className)}>
    {IDEAS.map((idea) => (
      <button key={idea.id} type="button" onClick={() => onPick(fromIdea(idea))} className="text-left rounded-[10px] p-3 bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] hover:bg-[var(--hover)]">
        <span className="block text-[13px] font-semibold">{idea.name}</span>
        <span className="block mt-1 text-[12px] text-[var(--color-text-muted)] leading-snug">{idea.blurb}</span>
      </button>
    ))}
  </div>
);

/** Tasks → Automations: "when this happens, do that". */
export const AutomationsView: React.FC = () => {
  const { list, runs, offline, error } = useAutomations();
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ d: Draft; n: number } | null>(null);
  const cur = draft ? null : list.find((a) => a.id === sel) ?? list[0];
  const blank = (): Draft => ({ name: '', enabled: true, trigger: { kind: 'folder', files: 'any' }, steps: [{ id: stepId(), kind: 'ask', prompt: '' }] });
  const startDraft = (d: Draft) => setDraft({ d, n: Date.now() });

  if (offline) return <Empty icon={<Workflow className="w-5 h-5" />} className="flex-1" title="Automations need the Lotus app" body="They run in Lotus’s background core, which this preview doesn’t have." />;

  return (
    <div className="flex-1 min-h-0 flex">
      <SidebarPane label="Automations">
        <PaneBar>
          <span className="text-[13px] font-semibold flex-1">Automations</span>
          {list.length > 0 && (
            <Popover align="right" className="!w-[300px] !max-h-[460px]" trigger={(_o, tg) => <Btn size="sm" variant="ghost" onClick={tg}>Ideas</Btn>}>
              {(close) => IDEAS.map((idea) => (
                <MenuItem key={idea.id} onClick={() => { startDraft(fromIdea(idea)); close(); }}>
                  <span className="flex flex-col"><span className="font-medium">{idea.name}</span><span className="text-[12px] text-[var(--color-text-muted)] whitespace-normal">{idea.blurb}</span></span>
                </MenuItem>
              ))}
            </Popover>
          )}
          <IconBtn label="New automation" onClick={() => startDraft(blank())}><Plus className="w-4 h-4" /></IconBtn>
        </PaneBar>
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {draft && <div className="w-full px-2.5 py-2 rounded-[8px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] text-[13px] font-medium">{draft.d.name || 'New automation'} <span className="text-[12px] text-[var(--color-text-muted)] font-normal">· not saved</span></div>}
          {list.map((a) => {
            const last = runs.find((r) => r.automationId === a.id);
            return (
              <button key={a.id} type="button" onClick={() => { setDraft(null); setSel(a.id); }} aria-current={cur?.id === a.id ? 'true' : undefined}
                className={cx('w-full text-left px-2.5 py-2 rounded-[8px]', cur?.id === a.id ? 'bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)]' : 'hover:bg-[var(--hover)]')}>
                <span className="flex items-center gap-1.5">
                  <span className={cx('w-1.5 h-1.5 rounded-full shrink-0', a.problem ? 'bg-[var(--c-orange,#f59e0b)]' : a.enabled ? 'bg-[var(--c-green)]' : 'bg-[var(--color-text-muted)] opacity-50')} aria-hidden="true" />
                  <span className="text-[13px] font-medium truncate flex-1">{a.name}</span>
                  {last?.running ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-accent-vibrant)]" aria-label="Running" /> : last && !last.ok ? <AlertCircle className="w-3.5 h-3.5 text-[var(--c-red)]" aria-label="Last run didn’t work" /> : null}
                </span>
                <span className="block pl-3 text-[12px] text-[var(--color-text-muted)] truncate">{a.enabled ? describeTrigger(a.trigger) : 'Off'}</span>
                <span className="block pl-3 text-[12px] text-[var(--color-text-muted)] truncate opacity-80">{describeSteps(a.steps)}</span>
              </button>
            );
          })}
          {!list.length && !draft && <p className="px-2 py-3 text-[12px] text-[var(--color-text-muted)]">No automations yet.</p>}
        </div>
      </SidebarPane>
      {error && !list.length && <div className="p-4"><Banner tone="error">{error}</Banner></div>}
      {draft ? <Editor key={draft.n} start={draft.d} runs={[]} onSaved={(a) => { setDraft(null); setSel(a.id); }} onGone={() => setDraft(null)} />
        : cur ? <Editor key={cur.id} start={cur} runs={runs.filter((r) => r.automationId === cur.id)} onSaved={(a) => setSel(a.id)} onGone={() => setSel(null)} />
        : (
          <div className="flex-1 overflow-y-auto"><div className="max-w-[820px] mx-auto px-6 py-8">
            <div className="text-center mb-5">
              <Workflow className="w-6 h-6 mx-auto text-[var(--color-accent-vibrant)]" aria-hidden="true" />
              <h2 className="mt-2 text-[17px] font-semibold">When this happens, Lotus does that</h2>
              <p className="mt-1 text-[13px] text-[var(--color-text-muted)] max-w-[520px] mx-auto">A file lands in a folder, a task finishes, the PC wakes up, you commit code or send a message from your phone: Lotus runs the steps you chose, one after another. They run while Lotus is open, also hidden in the tray.</p>
              <div className="mt-3"><Btn variant="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => startDraft(blank())}>New Automation</Btn></div>
            </div>
            <p className="text-[12px] font-semibold text-[var(--color-text-muted)] mb-2">Start from an idea</p>
            <Ideas onPick={startDraft} />
          </div></div>
        )}
    </div>
  );
};

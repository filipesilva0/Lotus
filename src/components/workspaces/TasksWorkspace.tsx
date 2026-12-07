import React, { useEffect, useState } from 'react';
import { useCommand } from '../../lib/commands';
import { BuiltinNotice, EngineNotice } from '../common/EngineNotice';
import { Bot, Cpu, History, SquareKanban, Plus, Smartphone, Workflow, X } from 'lucide-react';
import { LotusSettings } from '../../types/lotus';
import { tasks as store, useTasks } from '../../tasks/store';
import { useAgentPool, agentPool } from '../../agents/pool';
import { useHardware } from '../../hardware/monitor';
import { usePersisted } from '../../lib/persist';
import { Popover, SidebarPane } from '../common/Pane';
import { Banner, Btn, IconBtn, Segmented, cx } from '../common/ui';
import { useAutomations } from '../../tasks/automationStore';
import { KanbanBoard } from '../tasks/KanbanBoard';
import { TaskInspector } from '../tasks/TaskInspector';
import { RoutinesView } from '../tasks/RoutinesView';
import { ActivityView } from '../tasks/ActivityView';
import { AutomationsView } from '../tasks/AutomationsView';
import { PhoneView } from '../tasks/PhoneView';
import { ScalingCard } from '../hardware/ScalingCard';
import { PendingApprovals } from '../tasks/PendingApprovals';

export type TasksTab = 'board' | 'routines' | 'automations' | 'phone' | 'activity';
type Tab = TasksTab;
const TABS: Tab[] = ['board', 'routines', 'automations', 'phone', 'activity'];

const KIND: Record<string, string> = { task: 'Task', routine: 'Routine', automation: 'Automation', phone: 'Phone', skill: 'Skill', memory: 'Memory', other: 'Agent' };

/** Background agents: what is running and waiting, against the VRAM-safe limit. */
const AgentsButton: React.FC = () => {
  const pool = useAgentPool();
  const board = useTasks();
  const hw = useHardware();
  // The window's own background jobs (memory, skills) and the tasks and routines the core runs (phase 2).
  const jobs = [
    ...board.jobs.map((j) => ({ id: j.id, kind: j.key.split(':')[0], label: j.label, status: j.status, stop: () => store.stopJob(j.key) })),
    ...pool.jobs.map((j) => ({ id: j.id, kind: j.kind as string, label: j.label, status: j.status, stop: () => agentPool.cancel(j.id) })),
  ];
  const running = jobs.filter((j) => j.status === 'running');
  return (
    <Popover align="right" className="!w-[380px] !max-h-[520px]" trigger={(_o, t) => (
      <button type="button" onClick={t} aria-haspopup="dialog" title="Background agents and video memory"
        className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded-[6px] text-[12px] font-medium hover:bg-[var(--hover)]">
        <Bot className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)]" />
        <span className="tabular-nums">{running.length}/{pool.limit} agents</span>
        {hw.hw?.gpu && <span className="text-[var(--color-text-muted)] tabular-nums inline-flex items-center gap-1"><Cpu className="w-3 h-3" />{(hw.hw.gpu.freeMb / 1024).toFixed(1)} GB free</span>}
      </button>
    )}>
      {() => (
        <div className="p-1.5 space-y-2">
          <ScalingCard compact className="!shadow-none !bg-transparent !p-1.5" />
          <div>
            <p className="px-1.5 pb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">Jobs</p>
            {!jobs.length && <p className="px-1.5 pb-1 text-[12px] text-[var(--color-text-muted)]">Nothing running.</p>}
            {jobs.map((j) => (
              <div key={j.id} className="flex items-center gap-2 px-1.5 py-1 text-[12px]">
                <span className={j.status === 'running' ? 'w-1.5 h-1.5 rounded-full bg-[var(--c-green)] animate-pulse' : 'w-1.5 h-1.5 rounded-full bg-[var(--color-text-muted)] opacity-50'} aria-hidden="true" />
                <span className="text-[var(--color-text-muted)] w-[54px] shrink-0">{KIND[j.kind] ?? 'Agent'}</span>
                <span className="flex-1 truncate">{j.label}</span>
                <span className="text-[12px] text-[var(--color-text-muted)]">{j.status === 'running' ? 'running' : 'waiting'}</span>
                <IconBtn label={`Stop ${j.label}`} className="!w-5 !h-5" onClick={j.stop}><X className="w-3 h-3" /></IconBtn>
              </div>
            ))}
          </div>
        </div>
      )}
    </Popover>
  );
};

/**
 * Tasks: a Kanban board the user and Lotus share, scheduled routines, and the activity of both.
 * 0.21: skills, memory, soul and plugins moved to their own page, Assistant (AssistantWorkspace.tsx).
 */
export const TasksWorkspace: React.FC<{ settings: LotusSettings; ollamaUp: boolean | null; request?: { tab: TasksTab; n: number } | null }> = ({ settings, ollamaUp, request }) => {
  // A tab saved before 0.21 may be one that moved to Assistant; the board is shown instead.
  const [saved, setTab] = usePersisted<Tab>('lotus.tasks.tab.v1', 'board');
  const tab: Tab = TABS.includes(saved) ? saved : 'board';
  useEffect(() => { if (request) setTab(request.tab); }, [request?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const { tasks, routines, notice } = useTasks();
  const autos = useAutomations();
  // Which half of Automations was open last (schedule first: it's what most people start with).
  const [autoKind, setAutoKind] = usePersisted<'routines' | 'automations'>('lotus.tasks.autoKind.v1', 'routines');
  const [sel, setSel] = useState<string | null>(null);
  const cur = tasks.find((t) => t.id === sel) ?? null;
  // Activity for one task or routine (its inspector's "See Runs").
  const [focus, setFocus] = useState<{ ref: string; label: string } | null>(null);
  const showRuns = (ref: string, label: string) => { setFocus({ ref, label }); setTab('activity'); };
  const newTask = () => { setTab('board'); const t = store.add({ title: 'New task', status: 'todo' }); setSel(t.id); };
  useCommand('new-task', newTask);

  // Same layout as the other pages (T71, Filipe): no toolbar strip; the sections live in the sidebar
  // under the full-width "New Task" button, and the background-agents count sits at its foot.
  const SECTIONS: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'board', label: 'Board', icon: <SquareKanban className="w-4 h-4" /> },
    // 0.41 (critique #11): Routines and Automations were two pages doing nearly the same thing. They are one
    // page now: things Lotus does on a schedule, and things that start when something happens.
    { id: 'automations', label: 'Automations', icon: <Workflow className="w-4 h-4" /> },
    { id: 'phone', label: 'Phone', icon: <Smartphone className="w-4 h-4" /> },
    { id: 'activity', label: 'Activity', icon: <History className="w-4 h-4" /> },
  ];
  const navBtn = (on: boolean) => cx('w-full h-9 px-2.5 flex items-center gap-2.5 rounded-[8px] text-[13px] text-left', on ? 'bg-[var(--pressed)] font-medium' : 'text-[var(--color-text-muted)] hover:bg-[var(--hover)] hover:text-[var(--color-text-main)]');

  return (
    <div className="flex-1 min-h-0 flex bg-[var(--color-bg-panel)] overflow-hidden">
      <SidebarPane label="Automate">
        <div className="p-3"><Btn variant="primary" className="w-full" icon={<Plus className="w-3.5 h-3.5" />} onClick={newTask}>New Task</Btn></div>
        <nav className="px-2 space-y-0.5" aria-label="Tasks sections">
          {SECTIONS.map((t) => { const on = tab === t.id || (t.id === 'automations' && tab === 'routines'); return <button key={t.id} type="button" aria-current={on ? 'page' : undefined} onClick={() => setTab(t.id === 'automations' ? autoKind : t.id)} className={navBtn(on)}>{t.icon}{t.label}</button>; })}
        </nav>
        <div className="flex-1" />
        <div className="px-2 py-2 border-t border-[var(--sep)]"><AgentsButton /></div>
      </SidebarPane>
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">

      {ollamaUp === false && settings.llmBackend === 'ollama' && <EngineNotice id="ollama" purpose="" note="Lotus can't work on tasks or run routines until it starts. You can still plan on the board." className="px-4 pt-2" />}
      {ollamaUp === false && settings.llmBackend === 'builtin' && <BuiltinNotice kind="chat" purpose="so Lotus can work on tasks" className="px-4 pt-2" />}
      <PendingApprovals className="px-4 pt-3" />
      {notice && <div className="px-4 pt-3"><Banner tone="warn" action={<Btn size="sm" onClick={store.clearNotice}>OK</Btn>}>{notice}</Banner></div>}

      {tab === 'board' && (
        <div className="flex-1 min-h-0 flex">
          <KanbanBoard all={tasks} selected={sel} onSelect={setSel} />
          {cur && <TaskInspector key={cur.id} task={cur} all={tasks} onClose={() => setSel(null)} onShowRuns={() => showRuns(cur.id, `“${cur.title}”`)} />}
        </div>
      )}
      {(tab === 'routines' || tab === 'automations') && (
        <div className="px-4 pt-3 pb-1 flex items-center gap-3 border-b border-[var(--sep)]">
          <Segmented<'routines' | 'automations'> label="Kind of automation" value={tab} onChange={(v) => { setTab(v); setAutoKind(v); }}
            options={[{ id: 'routines', label: `On a schedule${routines.length ? ` · ${routines.length}` : ''}` }, { id: 'automations', label: `When something happens${autos.list.length ? ` · ${autos.list.length}` : ''}` }]} />
          <p className="text-[12px] text-[var(--color-text-muted)] truncate">{tab === 'routines' ? 'Lotus does it by itself at the times you set: a morning summary, a weekly review.' : 'A file arrives, a task is done, you message from your phone: Lotus does the steps you set.'}</p>
        </div>
      )}
      {tab === 'routines' && <RoutinesView list={routines} onShowRuns={(r) => showRuns(r.id, `“${r.name}”`)} />}
      {tab === 'automations' && <AutomationsView />}
      {tab === 'phone' && <PhoneView />}
      {tab === 'activity' && <ActivityView focus={focus} onClearFocus={() => setFocus(null)} />}
      </div>
    </div>
  );
};

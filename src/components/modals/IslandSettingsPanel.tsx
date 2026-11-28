import React, { useEffect, useState } from 'react';
import { Tip } from '../common/Tip';
import { Toggle } from '../common/Toggle';
import { Btn, Banner, Select, InfoNote, TextInput } from '../common/ui';
import { IslandSettings, loadIsland, saveIsland } from '../../island/state';
import { voicebox, VoiceProfile } from '../../services/voicebox';
import { invokeNative } from '../../lib/bus';
import { isTauri } from '../../lib/http';
import { LotusSettings } from '../../types/lotus';

const Row: React.FC<{ title: string; hint?: string; children?: React.ReactNode }> = ({ title, hint, children }) => (
  <div className="flex items-center justify-between gap-6 py-3.5">
    <div className="min-w-0">
      <p className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-text-main)]">{title}<Tip label={title} /></p>
      {hint && <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed">{hint}</p>}
    </div>
    {children && <div className="shrink-0">{children}</div>}
  </div>
);

const Group: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="py-3.5 border-b border-[var(--sep)] last:border-b-0">
    <h4 className="text-xs font-semibold text-[var(--color-text-muted)] mb-1">{title}</h4>
    <div className="divide-y divide-black/5 dark:divide-white/5">{children}</div>
  </section>
);

export const IslandSettingsPanel: React.FC<{ models: { id: string; name: string }[]; voiceEngine: LotusSettings['voiceEngine'] }> = ({ models, voiceEngine }) => {
  const [s, setS] = useState<IslandSettings>(loadIsland);
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [hooksOn, setHooksOn] = useState<boolean | null>(null);
  const [hookErr, setHookErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 0.26: Codex approvals.
  const [codexOn, setCodexOn] = useState<boolean | null>(null);
  const [codexErr, setCodexErr] = useState<string | null>(null);
  const [codexBusy, setCodexBusy] = useState(false);

  useEffect(() => {
    if (voiceEngine === 'voicebox') voicebox.listProfiles().then(setProfiles).catch(() => undefined);
    invokeNative<boolean>('hooks_installed').then((v) => setHooksOn(v ?? false));
    invokeNative<boolean>('codex_hooks_installed').then((v) => setCodexOn(v ?? false)).catch(() => setCodexOn(false));
  }, [voiceEngine]);

  const set = (p: Partial<IslandSettings>) => setS(saveIsland(p));

  const toggleHooks = async () => {
    setBusy(true); setHookErr(null);
    try {
      await invokeNative(hooksOn ? 'hooks_uninstall' : 'hooks_install');
      setHooksOn(!hooksOn);
    } catch (e) { setHookErr(String(e)); }
    finally { setBusy(false); }
  };

  const toggleCodex = async () => {
    setCodexBusy(true); setCodexErr(null);
    try {
      await invokeNative(codexOn ? 'codex_hooks_uninstall' : 'codex_hooks_install');
      setCodexOn(!codexOn);
    } catch (e) { setCodexErr(String(e)); }
    finally { setCodexBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Group title="Floating island">
        <Row title="Show the island" hint="A small pill at the top of your screen that appears only while something is happening (work, images, voice) or when Lotus needs your answer, then gets out of the way. Questions and permission requests always show, even with this off. Quick chat: Ctrl+Alt+Space.">
          <Toggle checked={s.enabled} onChange={(v) => set({ enabled: v })} ariaLabel="Show the island" />
        </Row>
        <Row title="Model" hint="Which chat model the island uses.">
          <Select value={s.model} onChange={(e) => set({ model: e.target.value })} className="!w-52" aria-label="Island model">
            <option value="">Same as main chat</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            {s.model && !models.some((m) => m.id === s.model) && <option value={s.model}>{s.model} (not installed)</option>}
          </Select>
        </Row>
        {voiceEngine === 'voicebox' ? (
          <Row title="Read-aloud voice" hint="Voicebox voice used when the island reads an answer or your clipboard.">
            <Select value={s.voiceProfileId} onChange={(e) => set({ voiceProfileId: e.target.value })} className="!w-52" aria-label="Island voice">
              <option value="">Same as the Voice page</option>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Row>
        ) : <div className="py-2.5"><InfoNote title="Read-aloud voice">The island reads with the voice in use on the Voice page. Change it there.</InfoNote></div>}
        <Row title="Collapse when I click away" hint="The chat folds back into the pill a few seconds after it loses focus.">
          <Toggle checked={s.autoCollapse} onChange={(v) => set({ autoCollapse: v })} ariaLabel="Collapse when I click away" />
        </Row>
        <Row title="Open with the mouse" hint="Push the mouse against the top centre of any screen and the island opens there, with your quick buttons, a note box and what's next.">
          <Toggle checked={s.wake} onChange={(v) => set({ wake: v })} ariaLabel="Open with the mouse" />
        </Row>
        {s.wake && (
          <Row title="How fast it opens" hint="How long the mouse rests at the top before the island opens. Slower means fewer surprises when you reach for a browser tab. On a screen with another screen above it, rest the mouse just below the top edge. It doesn't open by itself while a game, a film or a presentation fills the screen.">
            <Select value={s.wakeDelay} onChange={(e) => set({ wakeDelay: e.target.value as IslandSettings['wakeDelay'] })} className="!w-52" aria-label="How fast the island opens">
              <option value="quick">Quick</option>
              <option value="normal">Normal</option>
              <option value="slow">Slow</option>
            </Select>
          </Row>
        )}
        <Row title="Colour" hint="The island is a floating pill just below the top of your screen. Match Lotus: white in light mode, black in dark mode. Frosted glass: see-through, light or dark with Lotus; on Windows it really blurs whatever is behind it.">
          <Select value={s.surface} onChange={(e) => set({ surface: e.target.value as IslandSettings['surface'] })} className="!w-52" aria-label="Island colour">
            <option value="auto">Match Lotus</option>
            <option value="white">White</option>
            <option value="black">Black</option>
            <option value="glass">Frosted glass</option>
          </Select>
        </Row>
        <Row title="Keep it open" hint="Pinned, the island stays open until you unpin it. There is a pin button on the island too.">
          <Toggle checked={s.pinned} onChange={(v) => set({ pinned: v })} ariaLabel="Keep the island open" />
        </Row>
      </Group>

      <Group title="On the island">
        <Row title="Now playing" hint="Shows the song or video playing on this PC, with play, pause and skip.">
          <Toggle checked={s.media} onChange={(v) => set({ media: v })} ariaLabel="Now playing" />
        </Row>
        <Row title="Show what Lotus says" hint="While Lotus talks out loud (read-aloud, voice calls, spoken notices), its words show on the island line by line, like song lyrics.">
          <Toggle checked={s.prompter} onChange={(v) => set({ prompter: v })} ariaLabel="Show what Lotus says" />
        </Row>
        <Row title="Lyrics" hint="A lyrics button on Now playing. Listen on this PC: Lotus's Whisper writes down the words it hears in the music (private, works offline, best with clear vocals; needs a Whisper model). Look up online first: asks LRCLIB (lrclib.net) for the song's timed lyrics, sending only its title, artist and length, and listens when it has none. Windows only for now.">
          <Select value={s.lyrics} onChange={(e) => set({ lyrics: e.target.value as IslandSettings['lyrics'] })} className="!w-52" aria-label="Lyrics">
            <option value="off">Off</option>
            <option value="listen">Listen on this PC</option>
            <option value="online">Look up online first</option>
          </Select>
        </Row>
        <Row title="Offer to write down calls" hint="When a call or video call starts (Zoom, Teams, Discord, WhatsApp, a call in your browser…), the island asks whether to write it down live. Nothing is heard before you say yes, it stays on this PC, and you choose at the end whether to keep it. Tell everyone on the call first: in many places, transcribing a call needs everyone's agreement. Windows only for now; needs a Whisper model.">
          <Toggle checked={s.callOffer} onChange={(v) => set({ callOffer: v })} ariaLabel="Offer to write down calls" />
        </Row>
        <Row title="Pause music while Lotus talks" hint="Your music pauses during calls, dictation and read-aloud, and plays again when they end.">
          <Toggle checked={s.autoPause} onChange={(v) => set({ autoPause: v })} ariaLabel="Pause music while Lotus talks" />
        </Row>
        <Row title="Offer actions for copied text" hint="After you copy some text, the island offers Explain, Summarise, Translate, Fix wording and Read aloud. Everything stays on this PC. Copies from password managers are ignored.">
          <Toggle checked={s.clipboard} onChange={(v) => set({ clipboard: v })} ariaLabel="Offer actions for copied text" />
        </Row>
        <Row title="Clipboard history" hint="Keeps the last 50 things you copy (text only) so you can find them again, with Summarise, Translate, Fix and Copy again. It stays on this PC. Copies from password managers, and anything that looks like a password or key, are never kept. Clear it any time on the island.">
          <Toggle checked={s.clipHistory} onChange={(v) => set({ clipHistory: v })} ariaLabel="Clipboard history" />
        </Row>
        <Row title="Quick translate" hint="Select text in any app and press Ctrl+Alt+L: the translation shows on the island, ready to copy. Uses your chat model on this PC. With nothing selected, it translates what you copied.">
          <Toggle checked={s.quickTranslate} onChange={(v) => set({ quickTranslate: v })} ariaLabel="Quick translate" />
        </Row>
        {(s.clipboard || s.quickTranslate || s.clipHistory) && (
          <Row title="Translate into" hint="The language for Translate.">
            <TextInput value={s.translateTo} onChange={(e) => set({ translateTo: e.target.value })} className="!w-52" aria-label="Translate into" />
          </Row>
        )}
        <Row title="Where quick thoughts go" hint="Type a thought in the island's note box and press Ctrl+Enter to keep it here. Starting with “task:” or “note:” sends it there instead. The buttons beside the box still pick any of the three.">
          <Select value={s.thoughtTo} onChange={(e) => set({ thoughtTo: e.target.value as IslandSettings['thoughtTo'] })} className="!w-52" aria-label="Where quick thoughts go">
            <option value="memory">Memory</option>
            <option value="task">Tasks (To do)</option>
            <option value="notes">Notes file</option>
          </Select>
        </Row>
        <Row title="Notes file" hint="A Markdown file in Lotus Studio/Notes, one heading a day. Opens in any text editor.">
          <TextInput value={s.notesFile} onChange={(e) => set({ notesFile: e.target.value })} placeholder="Quick notes" className="!w-52" aria-label="Notes file name" />
        </Row>
        <Row title="Tell me when a long job ends" hint="A Windows notification when something that took a while finishes (Work, a routine, a video, a download, Claude Code or Codex), unless you're looking at Lotus.">
          <Select value={String(s.notifyAfter)} onChange={(e) => set({ notifyAfter: Number(e.target.value) as IslandSettings['notifyAfter'] })} className="!w-52" aria-label="Notify when a long job ends">
            <option value="0">Never</option>
            <option value="1">After 1 minute or more</option>
            <option value="3">After 3 minutes or more</option>
            <option value="10">After 10 minutes or more</option>
          </Select>
        </Row>
        <Row title="Ask about my screen" hint="A Screen quick button: the island takes a picture of your main screen and opens the quick chat with it, so you can ask about what you see. Nothing is taken until you press it, and the picture stays on this PC. Needs a chat model that can see pictures.">
          <Toggle checked={s.screenAsk} onChange={(v) => { const pins = v && !s.pins.includes('screen') && s.pins.length < 6 ? [...s.pins, 'screen'] : s.pins; set({ screenAsk: v, pins }); }} ariaLabel="Ask about my screen" />
        </Row>
        <Row title="Focus timer" hint="Minutes for a focus timer. Start one from the island, or with Focus on a task.">
          <Select value={String(s.focusMinutes)} onChange={(e) => set({ focusMinutes: Number(e.target.value) })} className="!w-52" aria-label="Focus timer minutes">
            {[15, 25, 45, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}
          </Select>
        </Row>
        <Row title="Calendar for Next up" hint="Paste your calendar's private address (in Google Calendar: Settings → your calendar → Secret address in iCal format; in Outlook: Settings → Shared calendars → Publish). Lotus reads it every 10 minutes to show your next meeting with a Join button. Leave empty to show only tasks and routines.">
          <TextInput value={s.calendarUrl} onChange={(e) => set({ calendarUrl: e.target.value.trim() })} placeholder="https://…/basic.ics" className="!w-52" aria-label="Calendar address" />
        </Row>
      </Group>

      <Group title="Shortcuts">
        {[['Ctrl + Alt + Space', 'Open the island chat'], ['Ctrl + Alt + D', 'Start or stop dictation'], ['Ctrl + Alt + T', 'Show or hide the island'], ['Ctrl + Alt + L', 'Translate the selected text']].map(([k, d]) => (
          <Row key={k} title={d}><kbd className="px-2 py-1 rounded-[6px] bg-black/5 dark:bg-white/10 text-xs font-semibold">{k}</kbd></Row>
        ))}
        <p className="text-xs text-[var(--color-text-muted)] pt-3">If a shortcut does nothing, another app may already be using it.</p>
      </Group>

      <Group title="Claude Code and Codex">
        <Row title="Show coding agents on the island" hint="See when a Claude Code or Codex session is working, approve or deny its permission prompts without switching windows, and get a notification when a long session ends.">
          <Toggle checked={s.agents} onChange={(v) => set({ agents: v })} ariaLabel="Show coding agents on the island" />
        </Row>
        <Row title={hooksOn ? 'Claude Code: connected' : 'Claude Code: not connected'}
          hint="Adds Lotus's hooks to your Claude Code settings file (a backup is saved next to it). Claude Code keeps working normally while Lotus is closed.">
          {isTauri
            ? <Btn variant={hooksOn ? 'ghost' : 'primary'} loading={busy} disabled={hooksOn === null} onClick={toggleHooks}>{hooksOn ? 'Disconnect' : 'Connect'}</Btn>
            : <span className="text-xs text-[var(--color-text-muted)]">Desktop app only</span>}
        </Row>
        {hookErr && <div className="pt-3"><Banner tone="error">{hookErr}</Banner></div>}
        <Row title={codexOn ? 'Codex: connected' : 'Codex: not connected'}
          hint="Adds Lotus's hooks to Codex's hooks file (~/.codex/hooks.json; a backup is saved next to it). The first time, Codex asks you to trust them: type /hooks in Codex and approve. Codex keeps working normally while Lotus is closed.">
          {isTauri
            ? <Btn variant={codexOn ? 'ghost' : 'primary'} loading={codexBusy} disabled={codexOn === null} onClick={toggleCodex}>{codexOn ? 'Disconnect' : 'Connect'}</Btn>
            : <span className="text-xs text-[var(--color-text-muted)]">Desktop app only</span>}
        </Row>
        {codexErr && <div className="pt-3"><Banner tone="error">{codexErr}</Banner></div>}
      </Group>
    </div>
  );
};

export const VoiceSettingsPanel: React.FC<{ settings: LotusSettings; onUpdateSettings: (p: Partial<LotusSettings>) => void }> = ({ settings, onUpdateSettings }) => (
  <Group title="Voice">
    <Row title="Read replies aloud" hint="Speaks each chat reply with the voice in use on the Voice page.">
      <Toggle checked={settings.autoReadResponses} onChange={(v) => onUpdateSettings({ autoReadResponses: v })} ariaLabel="Read replies aloud" />
    </Row>
    <Row title="Speak when Lotus needs you" hint="Reads aloud when an agent asks you something (“This happened. Should I continue with A, B or C?”), needs your permission, or finishes a piece of work. Uses the voice in use on the Voice page, or your computer's own voice when none is ready.">
      <Toggle checked={settings.voiceNotify === true} onChange={(v) => onUpdateSettings({ voiceNotify: v })} ariaLabel="Speak when Lotus needs you" />
    </Row>
    <Row title="Listen for my answer" hint="After a spoken question, Lotus listens and answers for you when you stop talking: say an option (“the second one”), “allow” or “deny”, or anything else. Needs a Whisper model (Models) to turn speech into text. Clicking or typing an answer still works.">
      <Toggle checked={settings.voiceAnswer !== false} onChange={(v) => onUpdateSettings({ voiceAnswer: v })} ariaLabel="Listen for my answer" />
    </Row>
    <p className="text-xs text-[var(--color-text-muted)] pt-3 leading-relaxed">Voices, effects, the speech-to-text language and voice calls are on the Voice page.</p>
  </Group>
);

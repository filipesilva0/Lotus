import React, { useState } from 'react';
import { Check, Loader2, MessageCircle, Send, Smartphone } from 'lucide-react';
import { phone as store, useAutomations } from '../../tasks/automationStore';
import type { PhoneApp, PhoneLink } from '../../tasks/automations';
import { Section } from '../common/Pane';
import { Toggle } from '../common/Toggle';
import { Banner, Btn, Empty, Segmented, TextInput, cx } from '../common/ui';

const STATE: Record<PhoneLink['state'], string> = { off: 'Off', connecting: 'Connecting…', waiting: 'Waiting for the pairing code', ready: 'Connected', error: 'Problem', paused: 'Paused' };

const SETUP: Record<PhoneApp, { name: string; steps: React.ReactNode[]; keyLabel: string; placeholder: string }> = {
  telegram: {
    name: 'Telegram',
    keyLabel: 'Bot key (from @BotFather)',
    placeholder: '123456789:AA…',
    steps: [
      <>In Telegram, open a chat with <b>@BotFather</b> and send <b>/newbot</b>. Pick any name.</>,
      <>BotFather replies with a key that looks like <span className="font-mono">123456789:AA…</span>. Paste it below and switch Telegram on.</>,
      <>Open your new bot in Telegram and send it the pairing code shown here.</>,
    ],
  },
  discord: {
    name: 'Discord',
    keyLabel: 'Bot token',
    placeholder: 'MTA…',
    steps: [
      <>Go to <b>discord.com/developers/applications</b>, press <b>New Application</b>, then open <b>Bot</b>.</>,
      <>On the Bot page, turn on <b>Message Content Intent</b>, press <b>Reset Token</b> and copy it. Paste it below and switch Discord on.</>,
      <>Under <b>OAuth2 → URL Generator</b>, tick <b>bot</b>, open the link and add the bot to a server you own (an empty one is fine). Then click the bot’s name and send it a direct message with the pairing code.</>,
    ],
  },
};

const AppCard: React.FC<{ app: PhoneApp; link: PhoneLink; code: string }> = ({ app, link, code }) => {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = SETUP[app];
  const save = async (p: { on?: boolean; token?: string }) => { setBusy(true); setErr(await store.set({ [app]: p })); setBusy(false); setToken(''); };
  const tone = link.state === 'ready' ? 'text-[var(--c-green)]' : link.state === 'error' ? 'text-[var(--c-red)]' : 'text-[var(--color-text-muted)]';
  return (
    <div className="rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] p-4">
      <div className="flex items-center gap-2">
        {app === 'telegram' ? <Send className="w-4 h-4 text-[var(--color-accent-vibrant)]" aria-hidden="true" /> : <MessageCircle className="w-4 h-4 text-[var(--color-accent-vibrant)]" aria-hidden="true" />}
        <span className="text-[14px] font-semibold flex-1">{s.name}</span>
        <span className={cx('text-[12px] inline-flex items-center gap-1', tone)}>
          {link.state === 'connecting' && <Loader2 className="w-3 h-3 animate-spin" />}
          {link.state === 'ready' && <Check className="w-3 h-3" />}
          {link.on ? (link.paired && link.state === 'ready' ? `Paired with ${link.who ?? 'you'}` : STATE[link.state]) : 'Off'}
        </span>
        <Toggle checked={link.on} disabled={!link.hasToken && !token} onChange={(v) => void save(token ? { on: v, token } : { on: v })} ariaLabel={`${s.name} on`} />
      </div>
      {link.error && <Banner tone={link.state === 'paused' ? 'info' : 'error'} className="mt-3">{link.error}</Banner>}
      {err && <Banner tone="error" className="mt-3">{err}</Banner>}
      {!link.paired && (
        <ol className="mt-3 space-y-1.5 list-decimal pl-5 text-[13px] leading-relaxed">
          {s.steps.map((x, i) => <li key={i}>{x}</li>)}
        </ol>
      )}
      <div className="mt-3 flex gap-2">
        <TextInput type="password" value={token} onChange={(e) => setToken(e.target.value)} aria-label={s.keyLabel} placeholder={link.hasToken ? 'Saved. Paste a new one to change it.' : s.placeholder} className="flex-1 font-mono !text-[12px]" autoComplete="off" />
        <Btn disabled={!token.trim() || busy} loading={busy} onClick={() => void save({ token: token.trim(), on: true })}>Save Key</Btn>
      </div>
      {link.on && !link.paired && link.hasToken && (
        <div className="mt-3 rounded-[10px] bg-[var(--hover)] p-3 text-center">
          <p className="text-[12px] text-[var(--color-text-muted)]">Send this code to your bot</p>
          <p className="mt-1 text-[26px] font-semibold tracking-[0.2em] tabular-nums select-all">{code}</p>
        </div>
      )}
      {link.paired && <div className="mt-3 flex justify-end"><Btn size="sm" variant="ghost" onClick={() => void store.unpair(app)}>Unpair</Btn></div>}
    </div>
  );
};

/** Tasks → Phone: message Lotus from Telegram or Discord, and let automations message you. */
export const PhoneView: React.FC = () => {
  const { phone, offline } = useAutomations();
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  if (offline) return <Empty icon={<Smartphone className="w-5 h-5" />} className="flex-1" title="Phone needs the Lotus app" body="The bots run in Lotus’s background core, which this preview doesn’t have." />;
  if (!phone) return <div className="flex-1 flex items-center justify-center"><Loader2 className="w-5 h-5 animate-spin text-[var(--color-text-muted)]" /></div>;
  const paired = phone.telegram.paired || phone.discord.paired;
  return (
    <div className="flex-1 overflow-y-auto"><div className="w-full max-w-[760px] mx-auto pb-6">
      <Section title="Message Lotus from your phone" hint="Make your own bot in Telegram or Discord (free, about two minutes), and Lotus answers it from this PC. Only you can use it: Lotus answers the one account that sends the pairing code. Your PC has to be on with Lotus open (it can be hidden in the tray).">
        <div className="space-y-3">
          <AppCard app="telegram" link={phone.telegram} code={phone.code} />
          <AppCard app="discord" link={phone.discord} code={phone.code} />
        </div>
      </Section>
      <Section title="What your phone may do">
        <Segmented<'chat' | 'tools'> label="Phone access" value={phone.mode} onChange={(m) => void store.set({ mode: m })}
          options={[{ id: 'chat', label: 'Ask and add tasks' }, { id: 'tools', label: 'Also use tools on this PC' }]} />
        <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">
          {phone.mode === 'chat' ? 'Lotus answers questions (with the web), shows your tasks, adds tasks and runs your automations. It can’t change files on this PC from your phone.'
            : 'Lotus can also use its tools (files, images, memory…). Anything risky still waits for you to press Allow on this PC.'}
        </p>
      </Section>
      <Section title="Things to send">
        <ul className="text-[13px] leading-relaxed space-y-0.5">
          <li><span className="font-mono">/tasks</span> — what is on your board</li>
          <li><span className="font-mono">/add Buy milk</span> — a task for you · <span className="font-mono">/lotus Plan the trip</span> — a task for Lotus</li>
          <li><span className="font-mono">/automations</span> and <span className="font-mono">/run name</span> — run an automation now</li>
          <li>Any other message is a question for Lotus. In Telegram, voice notes work too (with a dictation model).</li>
        </ul>
        <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">Automations can message you too: add the step “Send to my phone”.</p>
        {paired && (
          <div className="mt-3 flex items-center gap-3">
            <Btn size="sm" icon={<Send className="w-3.5 h-3.5" />} onClick={() => void store.test().then((e) => setTest(e ? { ok: false, text: e } : { ok: true, text: 'Sent. Check your phone.' }))}>Send a Test Message</Btn>
            {test && <span className={cx('text-[12px]', test.ok ? 'text-[var(--c-green)]' : 'text-[var(--c-red)]')}>{test.text}</span>}
          </div>
        )}
      </Section>
    </div></div>
  );
};

import type { ImageProposal } from '../../chat/imageProposal';
import { documentText } from '../../lib/docText';
import { Starters } from '../common/Starters';
import { CHAT_STARTERS } from '../../data/starters';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { offerUndo, flushUndo } from '../common/Alerts';
import { BuiltinNotice, EngineNotice } from '../common/EngineNotice';
import { BrainCircuit, EyeOff, Sparkles } from 'lucide-react';
import { useProjectContext } from '../../context/discover';
import { hardware, useHardware } from '../../hardware/monitor';
import { LotusSettings } from '../../types/lotus';
import { useChat, memoryOnFor } from '../../hooks/useChat';
import { Banner, Btn, Empty } from '../common/ui';
import { usePanels } from '../../lib/panels';
import { ChatSidebar } from '../chat/ChatSidebar';
import { ChatStream } from '../chat/ChatStream';
import { Composer } from '../chat/Composer';
import { ChatInspector, InspectorTab } from '../chat/ChatInspector';
import { contextItemFromText, estimateTokens, contextTokens, TEXT_EXT } from '../../chat/helpers';
import { usePersisted } from '../../lib/persist';
import { engineUrl } from '../../services/engineConfig';
import { folderSummary, folderToContext, pickFolderPath, readPickedFiles } from '../../chat/folder';
import { expandCommand, pluginCommands, usePlugins } from '../../plugins/store';
import type { LibraryTab } from '../library/LibraryPane';
import type { ResearchApi } from '../../research/store';
import { ResearchView } from '../research/ResearchWorkspace';
import { THINK_LEVELS, thinkFromCommand, thinkLabel, thinkLevelOf } from '../../chat/thinkLevel';

export interface ModelOption { id: string; name: string; tag: string }

interface Props {
  chat: ReturnType<typeof useChat>;
  settings: LotusSettings; onSettings: (p: Partial<LotusSettings>) => void;
  models: ModelOption[]; ollamaUp: boolean | null; onOpenModels: () => void;
  prefill?: { text: string; nonce: number } | null;
  onOpenLibrary: (tab: LibraryTab) => void;
  /** Deep research (owned by App so runs keep going on other pages). */
  research: ResearchApi; onOpenEngines: () => void;
  /** Yes on an image the chat proposed: App opens Images with its settings and starts it (0.10.1). */
  onCreateImage?: (p: ImageProposal) => void;
}


export const ChatWorkspace: React.FC<Props> = ({ chat, settings, onSettings, models, ollamaUp, onOpenModels, prefill, onOpenLibrary, research, onOpenEngines, onCreateImage }) => {
  const [starter, setStarter] = useState<{ text: string; nonce: number } | null>(null);
  const installedPlugins = usePlugins();
  const pluginCmds = useMemo(() => pluginCommands(installedPlugins), [installedPlugins]);
  const { active: session } = chat;
  const { right: showInspector, setRight: setShowInspector } = usePanels();
  const [tab, setTab] = usePersisted<InspectorTab>('lotus.chat.tab.v1', 'artifacts');
  const [focus, setFocus] = useState<{ code: string; nonce: number } | null>(null);
  const hw = useHardware();
  const numCtx = settings.autoScale ? hw.plan.numCtx : settings.contextWindow;
  const project = useProjectContext(session.folder);
  useEffect(() => { chat.setProjectContext(session.id, project.files); }, [session.id, project.files]); // eslint-disable-line react-hooks/exhaustive-deps
  const memOn = memoryOnFor(session);

  // Deep research: a task opens in place of the conversation. `pending` waits one render for a new task to exist.
  const [openResearch, setOpenResearch] = usePersisted<string | null>('lotus.chat.research.v1', null);
  const [pending, setPending] = useState<{ id: string; q: string } | null>(null);
  const rp = openResearch ? research.projects.find((x) => x.id === openResearch) ?? null : null;
  useEffect(() => { if (openResearch && !rp) setOpenResearch(null); }, [openResearch, rp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pending && research.projects.some((x) => x.id === pending.id)) { void research.startScoping(pending.id, pending.q); setPending(null); }
  }, [pending, research.projects]); // eslint-disable-line react-hooks/exhaustive-deps
  const startResearch = (q?: string) => {
    const id = research.create();
    setOpenResearch(id);
    if (q) setPending({ id, q });
  };
  const selectChat = (id: string) => { setOpenResearch(null); chat.setActiveId(id); };
  const toggleMemory = () => chat.toggleMemory(session.id);

  const used = useMemo(() => {
    if (session.usedTokens && !chat.isStreaming) return { n: session.usedTokens, exact: true };
    const n = estimateTokens(settings.systemPrompt + session.messages.map((m) => m.content + (m.thinking ? '' : '')).join('')) + contextTokens(session.context);
    return { n, exact: false };
  }, [session, settings.systemPrompt, chat.isStreaming]);
  const frac = used.n / Math.max(1, numCtx);

  const mentions = [
    ...(session.context ?? []).map((c) => ({ id: c.id, label: c.name, kind: 'file' as const })),
    ...models.map((m) => ({ id: m.id, label: m.id, kind: 'model' as const })),
  ];

  const onSend = async (text: string, files: File[]) => {
    // @mentions: a model name switches the model for this message; a file name forces its chunks in.
    let t = text, modelOverride: string | undefined; const forceFiles: string[] = [];
    for (const m of mentions) {
      const tag = `@${m.label}`;
      if (t.includes(tag)) { t = t.replace(tag, '').replace(/\s{2,}/g, ' ').trim(); if (m.kind === 'model') modelOverride = m.id; else forceFiles.push(m.label); }
    }
    return chat.send(t, { files, modelOverride, forceFiles });
  };

  const onCommand = (name: string, arg: string): string | void => {
    const pc = pluginCmds.find((c) => c.name === name);
    if (pc) {
      const text = expandCommand(pc.prompt, arg);
      void onSend(text, []).then((errs) => { if (errs.length) console.warn(errs.join(' ')); });
      return;
    }
    switch (name) {
      case 'research': if (arg.length < 8) return 'Add the research question after /research.'; startResearch(arg); return;
      case 'plugins': onOpenLibrary('plugins'); return;
      case 'library': onOpenLibrary('skills'); return;
      case 'new': chat.newChat(); return;
      case 'clear': chat.clearChat(); return;
      case 'incognito': chat.patchSession(session.id, (s) => ({ ...s, incognito: !s.incognito })); return session.incognito ? 'Incognito off. This chat will be saved.' : 'Incognito on. This chat won’t be saved and creates no memories.';
      case 'think': {
        const next = thinkFromCommand(arg, thinkLevelOf(session));
        if (!next) return 'Use /think off, low, medium, high or max.';
        chat.patchSession(session.id, (s) => ({ ...s, thinkLevel: next, thinking: next !== 'off' }));
        return next === 'off' ? 'Thinking off.' : `Thinking: ${thinkLabel(next)}. ${THINK_LEVELS.find((l) => l.id === next)!.hint}`;
      }
      case 'web': chat.patchSession(session.id, (s) => ({ ...s, webSearch: !s.webSearch })); return session.webSearch ? 'Web search off.' : `Web search on: when a message needs it, Lotus searches ${settings.webSearchProvider === 'searxng' ? 'your SearXNG' : 'the web (DuckDuckGo, Bing or Wikipedia)'} and reads the top pages.`;
      case 'memory': if (session.incognito) return 'Incognito chats never use memory.'; toggleMemory(); return memOn ? 'Memory off for this chat: nothing is recalled or learned.' : 'Memory on: Lotus recalls and learns again.';
      case 'search': chat.patchSession(session.id, (s) => ({ ...s, searchSources: !s.searchSources })); return session.searchSources ? 'Source search off.' : 'Source search on: keywords go to OpenAlex, arXiv and PubMed.';
      case 'model': { const m = models.find((x) => x.id.toLowerCase().includes(arg.toLowerCase())); if (!arg || !m) return `No installed model matches “${arg}”.`; onSettings({ selectedModel: m.id }); return `Model: ${m.id}`; }
      case 'temp': { const v = parseFloat(arg); if (!(v >= 0 && v <= 2)) return 'Use a number from 0 to 2.'; onSettings({ temperature: v }); return `Temperature ${v}`; }
      case 'seed': if (arg === 'off') { onSettings({ seed: null }); return 'Seed unlocked.'; } else { const v = parseInt(arg, 10); if (!Number.isFinite(v) || v < 0) return 'Use a whole number, or “off”.'; onSettings({ seed: v }); return `Seed locked to ${v}`; }
      case 'system': if (!arg) return 'Add the new system prompt after /system.'; onSettings({ systemPrompt: arg }); return 'System prompt updated.';
      case 'pin': chat.patchSession(session.id, (s) => ({ ...s, pinned: !s.pinned })); return;
    }
  };

  const mountFiles = async (files: File[]) => {
    for (const f of files) {
      const text = await documentText(f).catch(() => null);
      if (text !== null) chat.addContext(contextItemFromText(f.name, text, hardware.get().plan.chunkChars));
    }
  };

  const offline = ollamaUp === false;

  /**
   * Choose Folder. Desktop (0.9.1): the folder becomes this chat's folder, and the agent reads, searches
   * and edits what it needs there with its file tools; nothing is pasted into the conversation.
   * The browser preview has no real paths, so it still reads the picked files into the context.
   */
  const attachFolder = async (list?: FileList): Promise<string | void> => {
    if (!list) {
      const path = await pickFolderPath();
      if (path) chat.patchSession(session.id, (s) => ({ ...s, folder: path, folderOff: [] }));
      return;
    }
    const r = await readPickedFiles(list);
    if (!r) return;
    folderToContext(r, hardware.get().plan.chunkChars).forEach((item) => chat.addContext(item));
    if (r.files.length) { setTab('context'); setShowInspector(true); }
    return folderSummary(r);
  };

  // Deleting a conversation hides it at once and offers Undo; it is removed (and forgotten by
  // memory) only when the Undo note closes.
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [hiddenChats, setHiddenChats] = useState<Set<string>>(() => new Set());
  const unhideChat = (id: string) => setHiddenChats((h) => { const n = new Set(h); n.delete(id); return n; });
  const deleteChat = (id: string) => {
    const s = chat.sessions.find((x) => x.id === id);
    if (!s?.messages.length) { chat.deleteChat(id); return; }
    setHiddenChats((h) => new Set(h).add(id));
    if (chat.activeId === id) { const next = chat.sessions.find((x) => x.id !== id && !hiddenChats.has(x.id)); if (next) selectChat(next.id); else chat.newChat(); }
    offerUndo('Conversation deleted', () => { unhideChat(id); setOpenResearch(null); chatRef.current.setActiveId(id); }, () => { chatRef.current.deleteChat(id); unhideChat(id); });
  };
  useEffect(() => () => flushUndo(), []);

  return (
    <div className="flex-1 min-h-0 flex bg-[var(--color-bg-panel)] overflow-hidden">
      <ChatSidebar sessions={chat.sessions.filter((x) => !hiddenChats.has(x.id))} activeId={chat.activeId} folders={chat.folders} onFolders={chat.setFolders}
        onSelect={selectChat} onNew={() => { setOpenResearch(null); chat.newChat(); }} onDelete={deleteChat} onPatch={chat.patchSession}
        research={{ projects: research.projects, openId: rp?.id ?? null, onOpen: (id) => { research.setActiveId(id); setOpenResearch(id); }, onNew: () => startResearch(), onDelete: research.remove }} />

      {rp ? (
        <ResearchView r={research} p={rp} models={models.map((m) => m.id)} ollamaUp={ollamaUp} onOpenEngines={onOpenEngines} onClose={() => setOpenResearch(null)} />
      ) : (<>

      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {session.incognito && <p className="px-6 pt-3 text-[12px] text-[var(--color-text-muted)] flex items-center gap-1.5"><EyeOff className="w-3.5 h-3.5" />Incognito: this conversation isn't saved and creates no memories.</p>}
        {!session.incognito && session.memoryOff && <p className="px-6 pt-3 text-[12px] text-[var(--color-text-muted)] flex items-center gap-1.5"><BrainCircuit className="w-3.5 h-3.5" />Memory paused: this chat doesn't recall past conversations, facts or skills, and nothing new is learned.</p>}
        {session.messages.length === 0 ? (
          <div className="flex-1 flex"><Empty icon={<Sparkles className="w-5 h-5" />} title="What can I help with?" className="flex-1"
            body={`Chatting with ${settings.selectedModel || 'a local model'} on this computer. Local models can make mistakes, so check important facts. Type / for commands or @ to mention a model or file.`}
            action={<Starters id="chat" groups={CHAT_STARTERS} className="max-w-[640px]" onPick={(text) => setStarter({ text, nonce: Date.now() })} />} /></div>
        ) : (
          <ChatStream session={session} isStreaming={chat.isStreaming} autoScroll={settings.autoScroll} reasoningMode={settings.reasoningBlockMode}
            onEdit={chat.editMessage} onRegenerate={chat.regenerate} onSwitch={chat.switchTo} onMemory={chat.rateMemory} onFeedback={chat.rateReply}
            onOpenArtifact={(_l, code) => { setTab('artifacts'); setShowInspector(true); setFocus({ code, nonce: Date.now() }); }}
            onAnswer={(id, text) => void chat.answerPoll(id, text)}
            onInstall={(id, target, allow) => void chat.decideInstall(id, target, allow)}
            onImage={(id, proposal, yes) => { chat.decideImage(id, yes); if (yes) onCreateImage?.(proposal); }}
            onStep={(id, step, allow, always) => chat.decideAgentStep(id, step, allow, always)} />
        )}
        <Composer model={settings.selectedModel} streaming={chat.isStreaming} disabled={offline} sendOnEnter={settings.sendOnEnter}
          models={models} onModel={(id) => onSettings({ selectedModel: id })} onOpenModels={onOpenModels}
          onAttachFolder={attachFolder} folder={session.folder ?? null} onClearFolder={() => chat.patchSession(session.id, (x) => ({ ...x, folder: undefined, folderOff: [] }))} extraCommands={pluginCmds.map((c) => ({ name: c.name, args: c.args || undefined, help: c.help }))}
          thinkLevel={thinkLevelOf(session)} onThinkLevel={(l) => chat.patchSession(session.id, (s) => ({ ...s, thinkLevel: l, thinking: l !== 'off' }))}
          webOn={!!session.webSearch} onToggleWeb={() => chat.patchSession(session.id, (s) => ({ ...s, webSearch: !s.webSearch }))}
          memoryOn={memOn} incognito={!!session.incognito} onToggleMemory={toggleMemory}
          onToggleIncognito={() => chat.patchSession(session.id, (s) => ({ ...s, incognito: !s.incognito }))}
          contextUsed={frac} contextTitle={`Context: ${used.exact ? '' : 'about '}${used.n.toLocaleString()} of ${numCtx.toLocaleString()} tokens used${used.exact ? ' (measured by the model server)' : ' (estimated)'}${settings.autoScale ? '. Context is sized to free video memory.' : ''}`}
          onOpenLibrary={onOpenLibrary} onResearch={(q) => startResearch(q)}
          above={offline ? (settings.llmBackend === 'builtin' ? <BuiltinNotice kind="chat" purpose="to chat" className="mb-2 px-1" /> : <EngineNotice id="ollama" purpose="to chat" className="mb-2 px-1" />) : undefined}
          mentions={mentions} prefill={starter && (!prefill || starter.nonce > prefill.nonce) ? starter : prefill} onSend={onSend} onCommand={onCommand} onStop={chat.stop} />
      </div>

      {showInspector && (
        <ChatInspector tab={tab} onTab={setTab} session={session} settings={settings} onSettings={onSettings}
          memory={chat.memory} onMemory={chat.setMemory} onContext={chat.patchContext} onAddFiles={mountFiles} raw={chat.raw}
          focusArtifact={focus} searchOn={!!session.searchSources} onToggleSearch={() => chat.patchSession(session.id, (s) => ({ ...s, searchSources: !s.searchSources }))}
          project={project} onFolder={(folder) => chat.patchSession(session.id, (s) => ({ ...s, folder: folder ?? undefined, folderOff: [] }))}
          onToggleFile={(rel) => chat.patchSession(session.id, (s) => ({ ...s, folderOff: s.folderOff?.includes(rel) ? s.folderOff.filter((r) => r !== rel) : [...(s.folderOff ?? []), rel] }))} />
      )}
      </>)}
    </div>
  );
};

import type { ImageProposal } from '../../chat/imageProposal';
import type { VideoProposal } from '../../chat/videoProposal';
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
import { THINK_LEVELS, thinkFromCommand, thinkLabel, thinkLevelOf, type ThinkLevel } from '../../chat/thinkLevel';
import { CompareMenu, ExportMenu, LeavesPcNote, PresetMenu, RulesChip, RulesEditor, StyleMenu, type CompareOption } from '../chat/ChatTools';
import { cleanCompare, howItRuns, MAX_ANSWERS, pairCandidate, resolvePick, resolvePicks, type CompareSettings, type ResolveCtx } from '../../chat/compare';
import { SplitView } from '../chat/SplitView';
import { prettyModelName } from '../../models/names';
import { GitCompareArrows } from 'lucide-react';
import { applyPreset, cleanPresets, leavesPc, presetFromCurrent, presetStillOn, presetWhere, type ModelPreset } from '../../chat/presets';
import { providerFor, serviceSettings } from '../../services/cloud';
import { allPersonalities } from '../../chat/personalities';
import { REPLY_STYLES, replyStyleOf } from '../../chat/replyStyle';
import { allTemplates, cleanTemplateName, expandTemplate, templateNameProblem } from '../../chat/templates';
import { rulesSign } from '../../chat/rulesFiles';
import { seesImages } from '../../chat/vision';
import { runExport } from '../../chat/exportRun';
import type { ExportFormat } from '../../chat/exportChat';
import { SLASH } from '../chat/Composer';
import { PromptNotice } from '../common/PromptBox';
import { useAssistantName } from '../../lib/identity';
import { useBuiltins } from '../../lib/builtins';
import { rpc } from '../../lib/core';
import { revealPath } from '../../lib/open';
import { isTauri } from '../../lib/http';
import { uid } from '../../lib/persist';
import type { ReplyStyle } from '../../types/lotus';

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
  /** 0.43: Yes on a video the chat planned: App opens Video and starts it. */
  onCreateVideo?: (p: VideoProposal) => void;
}


export const ChatWorkspace: React.FC<Props> = ({ chat, settings, onSettings, models, ollamaUp, onOpenModels, prefill, onOpenLibrary, research, onOpenEngines, onCreateImage, onCreateVideo }) => {
  const [starter, setStarter] = useState<{ text: string; nonce: number } | null>(null);
  const installedPlugins = usePlugins();
  const pluginCmds = useMemo(() => pluginCommands(installedPlugins), [installedPlugins]);
  // 0.25: saved command templates (/summarise…), personalities, reply style, export, rules.
  const templates = useMemo(() => allTemplates(settings.commandTemplates), [settings.commandTemplates]);
  const personalities = useMemo(() => allPersonalities(settings.personalities), [settings.personalities]);
  const assistantName = useAssistantName();
  const builtinState = useBuiltins();
  const [toolNote, setToolNote] = useState<{ text: string; path?: string; error?: boolean } | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const { active: session } = chat;
  const { right: showInspector, setRight: setShowInspector } = usePanels();
  const [tab, setTab] = usePersisted<InspectorTab>('lotus.chat.tab.v1', 'artifacts');
  const [focus, setFocus] = useState<{ code: string; nonce: number } | null>(null);
  const hw = useHardware();
  const numCtx = settings.autoScale ? hw.plan.numCtx : settings.contextWindow;
  const project = useProjectContext(session.folder);
  useEffect(() => { chat.setProjectContext(session.id, project.files); }, [session.id, project.files]); // eslint-disable-line react-hooks/exhaustive-deps
  const memOn = memoryOnFor(session);
  const style = replyStyleOf(session.replyStyle, settings.replyStyle);
  const sees = seesImages({ backend: settings.llmBackend, model: settings.selectedModel, builtinModels: builtinState.models, caps: hw.caps });
  const sign = rulesSign(project.files, session.folderOff);
  useEffect(() => setToolNote(null), [session.id]);

  // 0.28: presets (a model with its settings and personality), and the note when chat leaves the PC.
  const presets = useMemo(() => cleanPresets(settings.modelPresets), [settings.modelPresets]);
  const activePreset = presets.find((p) => p.id === settings.activePresetId);
  const presetOn = presetStillOn(activePreset, settings) ? activePreset!.id : '';
  const serviceName = (u: string) => providerFor(u, settings.cloudProviders)?.name;
  const cloudService = leavesPc(settings, engineUrl('ollama')) ? (settings.llmBackend === 'ollama' ? 'Ollama on another computer' : serviceName(settings.llamacppUrl) ?? (() => { try { return new URL(settings.llamacppUrl).hostname; } catch { return 'a cloud service'; } })()) : null;
  const pickPreset = (p: ModelPreset) => {
    const a = applyPreset(p);
    // A cloud preset uses that service's own key (Settings → Models).
    onSettings({ ...a.settings, ...(p.backend === 'llamacpp' && p.url ? serviceSettings(p.url) : {}) });
    chat.patchSession(session.id, (s) => ({ ...s, ...a.session }));
  };
  const savePreset = (name: string, idea?: { temperature: number; thinkLevel: ThinkLevel }) => {
    const p = presetFromCurrent(uid('preset'), name, settings, { thinkLevel: idea?.thinkLevel ?? thinkLevelOf(session), personalityId: session.personalityId });
    const next = idea ? { ...p, temperature: idea.temperature } : p;
    onSettings({ modelPresets: [...presets, next], activePresetId: next.id, ...(idea ? { temperature: idea.temperature } : {}) });
    if (idea) chat.patchSession(session.id, (s) => ({ ...s, thinkLevel: idea.thinkLevel, thinking: idea.thinkLevel !== 'off' }));
  };

  // 0.29: Compare (two or three answers side by side, optionally combined) and two chats side by side.
  const cmp = cleanCompare(settings.compare);
  const setCmp = (p: Partial<CompareSettings>) => onSettings({ compare: { ...cmp, ...p } });
  const rctx: ResolveCtx = {
    presets, selectedModel: settings.selectedModel, llmBackend: settings.llmBackend, llamacppUrl: settings.llamacppUrl, temperature: settings.temperature,
    think: thinkLevelOf(session), personalityId: session.personalityId, ollamaUrl: engineUrl('ollama'), serviceName,
  };
  const compareOptions: CompareOption[] = [
    ...(settings.selectedModel ? [{ pick: 'current', label: `Chosen now: ${prettyModelName(settings.selectedModel) || settings.selectedModel}`, hint: resolvePick('current', rctx)?.where ?? '' }] : []),
    ...presets.map((p) => { const t = resolvePick(`preset:${p.id}`, rctx); return { pick: `preset:${p.id}`, label: p.name, hint: `${prettyModelName(p.model) || p.model} · ${t?.where ?? ''}`, cloud: !!t?.remote }; }),
    ...models.filter((m) => m.id !== settings.selectedModel).slice(0, 12).map((m) => { const t = resolvePick(`model:${m.id}`, rctx); return { pick: `model:${m.id}`, label: prettyModelName(m.id) || m.id, hint: `Model · ${t?.where ?? ''}`, cloud: !!t?.remote }; }),
  ];
  const cmpTargets = resolvePicks(cmp.picks.filter((p) => compareOptions.some((o) => o.pick === p)), rctx);
  const cmpCombiner = cmp.combine ? resolvePick(cmp.combiner, rctx) ?? resolvePick('current', rctx) : null;
  const cmpHow = cmpTargets.length >= 2 ? `${howItRuns(cmpTargets, null)}${pairCandidate(cmpTargets) ? ' If your graphics card has room for two built-in models, Lotus runs them at the same time.' : ''}` : '';
  const compareOn = !!session.compareOn && !session.split && cmpTargets.length >= 2;
  const splitTargets = session.split ? [resolvePick(session.split.picks[0], rctx), resolvePick(session.split.picks[1], rctx)] as const : null;
  const startSplit = () => {
    const two = cmpTargets.slice(0, 2);
    if (two.length < 2) return;
    setOpenResearch(null);
    chat.newSplit([two[0].key, two[1].key], [two[0].label, two[1].label]);
  };
  const continueSide = (lane: 0 | 1) => {
    const t = splitTargets?.[lane];
    if (!t) return;
    // The side's model (or preset) becomes what is chosen, so the new chat carries on with it.
    if (t.key.startsWith('preset:')) { const p = presets.find((x) => `preset:${x.id}` === t.key); if (p) { const a = applyPreset(p); onSettings({ ...a.settings, ...(p.backend === 'llamacpp' && p.url ? serviceSettings(p.url) : {}) }); } }
    else if (t.key.startsWith('model:')) onSettings({ selectedModel: t.model, activePresetId: '' });
    chat.splitToChat(lane, t.model);
  };

  const doExport = async (f: ExportFormat) => {
    setToolNote(null);
    try { setToolNote(await runExport(session, f, assistantName)); }
    catch (e) { setToolNote({ text: `Couldn’t export: ${(e as Error).message}`, error: true }); }
  };
  const setStyle = (v: ReplyStyle | undefined) => chat.patchSession(session.id, (s) => ({ ...s, replyStyle: v }));
  const saveTemplate = (rawName: string): string => {
    const name = cleanTemplateName(rawName);
    const last = [...session.messages].reverse().find((m) => m.role === 'user' && m.content.trim());
    if (!last) return 'Send a message first: /save keeps the last message you sent as a command.';
    const taken = [...SLASH.map((c) => c.name), ...pluginCmds.map((c) => c.name), ...templates.map((t) => t.name)];
    const problem = templateNameProblem(name, taken);
    if (problem) return problem;
    onSettings({ commandTemplates: [...(settings.commandTemplates ?? []), { id: uid('tpl'), name, prompt: last.content.trim(), help: last.content.replace(/\s+/g, ' ').trim().slice(0, 50) }] });
    return `Saved as /${name}. Type /${name} to send it again; add text after it and it goes at the end. Change it in Assistant › Commands.`;
  };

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
    if (session.split) {
      if (!splitTargets?.[0] || !splitTargets[1]) return ['One side’s preset or model is gone, so this side-by-side chat can’t continue. Start a new one from Compare.'];
      return chat.sendSplit(t, [splitTargets[0], splitTargets[1]], files);
    }
    if (compareOn && !modelOverride) return chat.sendCompare(t, { files, targets: cmpTargets, combiner: cmpCombiner, blind: cmp.blind });
    return chat.send(t, { files, modelOverride, forceFiles });
  };

  const onCommand = (name: string, arg: string): string | void => {
    const tpl = templates.find((t) => t.name === name);
    if (tpl) {
      void onSend(expandTemplate(tpl.prompt, arg), []).then((errs) => { if (errs.length) console.warn(errs.join(' ')); });
      return;
    }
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
      case 'export': {
        const f = ({ md: 'md', markdown: 'md', word: 'docx', docx: 'docx', pdf: 'pdf', page: 'html', html: 'html', copy: 'html' } as Record<string, ExportFormat>)[arg.toLowerCase() || 'md'];
        if (!f) return 'Use /export md, word, pdf or page.';
        if (!session.messages.length) return 'This chat is empty, so there is nothing to export.';
        void doExport(f); return;
      }
      case 'style': {
        const st = REPLY_STYLES.find((x) => x.id === arg.toLowerCase());
        if (!st) return `Use /style ${REPLY_STYLES.map((x) => x.id).join(', ')}.`;
        setStyle(st.id); return `Reply style for this chat: ${st.label}. ${st.hint}.`;
      }
      case 'save': return saveTemplate(arg);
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
  const deleteChats = (ids: string[]) => {
    const keep = ids.filter((id) => chat.sessions.some((x) => x.id === id));
    if (!keep.length) return;
    setHiddenChats((h) => { const n = new Set(h); keep.forEach((id) => n.add(id)); return n; });
    if (keep.includes(chat.activeId)) { const next = chat.sessions.find((x) => !keep.includes(x.id) && !hiddenChats.has(x.id)); if (next) selectChat(next.id); else chat.newChat(); }
    const unhide = () => setHiddenChats((h) => { const n = new Set(h); keep.forEach((id) => n.delete(id)); return n; });
    offerUndo(`${keep.length} conversations deleted`, unhide, () => { keep.forEach((id) => chatRef.current.deleteChat(id)); unhide(); });
  };
  useEffect(() => () => flushUndo(), []);

  return (
    <div className="flex-1 min-h-0 flex bg-[var(--color-bg-panel)] overflow-hidden">
      <ChatSidebar sessions={chat.sessions.filter((x) => !hiddenChats.has(x.id))} activeId={chat.activeId} folders={chat.folders} onFolders={chat.setFolders}
        onSelect={selectChat} onNew={() => { setOpenResearch(null); chat.newChat(); }} onDelete={deleteChat} onDeleteMany={deleteChats} onPatch={chat.patchSession}
        research={{ projects: research.projects, openId: rp?.id ?? null, onOpen: (id) => { research.setActiveId(id); setOpenResearch(id); }, onNew: () => startResearch(), onDelete: research.remove }} />

      {rp ? (
        <ResearchView r={research} p={rp} models={models.map((m) => m.id)} ollamaUp={ollamaUp} onOpenEngines={onOpenEngines} onClose={() => setOpenResearch(null)} />
      ) : (<>

      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        {session.incognito && <p className="px-6 pt-3 text-[12px] text-[var(--color-text-muted)] flex items-center gap-1.5"><EyeOff className="w-3.5 h-3.5" />Incognito: this conversation isn't saved and creates no memories.</p>}
        {!session.incognito && session.memoryOff && <p className="px-6 pt-3 text-[12px] text-[var(--color-text-muted)] flex items-center gap-1.5"><BrainCircuit className="w-3.5 h-3.5" />Memory paused: this chat doesn't recall past conversations, facts or skills, and nothing new is learned.</p>}
        {session.split ? (
          <SplitView session={session} targets={[splitTargets?.[0] ?? null, splitTargets?.[1] ?? null]} isStreaming={chat.isStreaming} autoScroll={settings.autoScroll} onContinue={continueSide} />
        ) : session.messages.length === 0 ? (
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
            onVideo={(id, proposal, yes) => { chat.decideVideo(id, yes); if (yes) onCreateVideo?.(proposal); }}
            onStep={(id, step, allow, always, change) => chat.decideAgentStep(id, step, allow, always, change)}
            onRewind={chat.rewindTo} onCancelRewind={chat.cancelRewind} onBranch={(id) => { chat.branchChat(id); }}
            allSessions={chat.sessions.filter((x) => !hiddenChats.has(x.id))} onOpenChat={selectChat} onKeep={chat.keepCompared}
            onSaveSkill={session.incognito ? undefined : (id) => void chat.saveSkill(id)} />
        )}
        <Composer model={settings.selectedModel} streaming={chat.isStreaming} disabled={offline} sendOnEnter={settings.sendOnEnter}
          onTyping={session.compareOn || session.split ? undefined : chat.warm}
          models={models} onModel={(id) => onSettings({ selectedModel: id })} onOpenModels={onOpenModels}
          onAttachFolder={attachFolder} folder={session.folder ?? null} onClearFolder={() => chat.patchSession(session.id, (x) => ({ ...x, folder: undefined, folderOff: [] }))} extraCommands={[...templates.map((t) => ({ name: t.name, args: '[text]', help: t.help, kind: 'template' as const })), ...pluginCmds.map((c) => ({ name: c.name, args: c.args || undefined, help: c.help }))]}
          seesImages={sees}
          trayExtra={<>
            {!session.split && <CompareMenu on={!!session.compareOn} onToggle={(on) => chat.patchSession(session.id, (s) => ({ ...s, compareOn: on || undefined }))}
              options={compareOptions} picks={cmp.picks} onPicks={(picks) => { setCmp({ picks }); if (picks.length < 2 && session.compareOn) chat.patchSession(session.id, (s) => ({ ...s, compareOn: undefined })); }}
              blind={cmp.blind} onBlind={(blind) => setCmp({ blind })} combine={cmp.combine} onCombine={(combine) => setCmp({ combine })} combiner={cmp.combiner} onCombiner={(combiner) => setCmp({ combiner })}
              how={cmpHow} onSplit={startSplit} max={MAX_ANSWERS} />}
            <PresetMenu presets={presets} activeId={presetOn} where={(p) => presetWhere(p, serviceName)} onPick={pickPreset} onSave={savePreset}
              onManage={() => window.dispatchEvent(new CustomEvent('lotus:open-settings', { detail: 'models' }))} />
            <StyleMenu personalities={personalities} personalityId={session.personalityId ?? ''} onPersonality={(id) => chat.patchSession(session.id, (s) => ({ ...s, personalityId: id || undefined }))}
              style={style} styleIsDefault={!session.replyStyle} onStyle={setStyle} onManage={() => onOpenLibrary('personalities')} />
            <ExportMenu disabled={!session.messages.length} onExport={(f) => void doExport(f)} />
            {session.folder && isTauri && <RulesChip sign={sign ?? 'Add Rules'} onOpen={() => setRulesOpen(true)} />}
          </>}
          thinkLevel={thinkLevelOf(session)} onThinkLevel={(l) => chat.patchSession(session.id, (s) => ({ ...s, thinkLevel: l, thinking: l !== 'off' }))}
          webOn={!!session.webSearch} onToggleWeb={() => chat.patchSession(session.id, (s) => ({ ...s, webSearch: !s.webSearch }))}
          memoryOn={memOn} incognito={!!session.incognito} onToggleMemory={toggleMemory}
          onToggleIncognito={() => chat.patchSession(session.id, (s) => ({ ...s, incognito: !s.incognito }))}
          contextUsed={frac} contextTitle={`Context: ${used.exact ? '' : 'about '}${used.n.toLocaleString()} of ${numCtx.toLocaleString()} tokens used${used.exact ? ' (measured by the model server)' : ' (estimated)'}${settings.autoScale ? '. Context is sized to free video memory.' : ''}`}
          onOpenLibrary={onOpenLibrary} onResearch={(q) => startResearch(q)}
          above={<>
            {compareOn && (
              <p role="note" className="mb-2 px-1 flex items-center gap-1.5 text-[12px]">
                <GitCompareArrows className="w-3.5 h-3.5 shrink-0 text-[var(--color-accent-vibrant)]" aria-hidden="true" />
                <span>Compare is on: <span className="font-medium">{cmpTargets.map((t) => t.label).join(', ')}</span> answer each message{cmpCombiner ? `, and ${cmpCombiner.label} combines them` : ''}.{cmpTargets.some((t) => t.remote) ? ' Cloud answers leave this PC.' : ''}</span>
                <button type="button" className="shrink-0 whitespace-nowrap font-medium text-[var(--color-accent-vibrant)] hover:underline" onClick={() => chat.patchSession(session.id, (s) => ({ ...s, compareOn: undefined }))}>Turn Off</button>
              </p>
            )}
            {session.split && (
              <p role="note" className="mb-2 px-1 text-[12px] text-[var(--color-text-muted)]">
                Side by side: each message goes to both sides.{splitTargets && (splitTargets[0]?.remote || splitTargets[1]?.remote) ? <span className="text-[var(--c-orange)]"> Messages to {[splitTargets[0], splitTargets[1]].filter((t) => t?.remote).map((t) => t!.where.replace(/^Cloud: /, '')).join(' and ')} leave this PC.</span> : ' Everything stays on this PC.'}
              </p>
            )}
            {cloudService && !session.split && <LeavesPcNote service={cloudService} onLocal={() => onSettings({ llmBackend: 'builtin', activePresetId: '' })} />}
            {offline && (settings.llmBackend === 'builtin' ? <BuiltinNotice kind="chat" purpose="to chat" className="mb-2 px-1" /> : <EngineNotice id="ollama" purpose="to chat" className="mb-2 px-1" />)}
            {toolNote && (
              <PromptNotice tone={toolNote.error ? 'error' : 'info'}>
                {toolNote.text}
                {toolNote.path && isTauri && <button type="button" className="ml-2 font-medium text-[var(--color-accent-vibrant)] hover:underline" onClick={() => void revealPath(toolNote.path!).catch(() => undefined)}>Show in Folder</button>}
                {toolNote.path && <button type="button" className="ml-2 font-medium text-[var(--color-accent-vibrant)] hover:underline" onClick={() => void rpc('chat_export_open', { path: toolNote.path }).catch(() => undefined)}>Open</button>}
                <button type="button" aria-label="Dismiss" className="ml-2 opacity-70 hover:opacity-100" onClick={() => setToolNote(null)}>×</button>
              </PromptNotice>
            )}
          </>}
          mentions={mentions} prefill={starter && (!prefill || starter.nonce > prefill.nonce) ? starter : prefill} onSend={onSend} onCommand={onCommand} onStop={chat.stop} />
      </div>

      {session.folder && (
        <RulesEditor open={rulesOpen} onClose={() => setRulesOpen(false)} folder={session.folder} files={project.files} off={session.folderOff ?? []}
          onToggle={(rel) => chat.patchSession(session.id, (s) => ({ ...s, folderOff: s.folderOff?.includes(rel) ? s.folderOff.filter((r) => r !== rel) : [...(s.folderOff ?? []), rel] }))}
          onSave={async (rel, content) => { await rpc('rules_write', { root: session.folder, rel, content }); await project.refresh(); }} />
      )}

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

// 0.25: the finished chat tools. Go back to any point, branch into a new chat, project colours and
// moving several chats, export (Markdown with pictures, Word with pictures, a tidy page), reply styles,
// personalities, the vision warning, rules files, Ctrl+K editing and saved / commands.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import type { ChatMessage, ChatSession } from '../../src/types/lotus';
import { appendAfterRewind, branchFrom, branchPoints, childBranches, rewindIndex, visibleMessages } from '../../src/chat/rewind';
import { switchBranch } from '../../src/chat/branching';
import { expandTemplate, cleanTemplateName, templateNameProblem, allTemplates, BUILTIN_TEMPLATES } from '../../src/chat/templates';
import { moveChats, selectChats, folderColour } from '../../src/chat/folders';
import { REPLY_STYLES, replyStyleBlock, replyStyleOf } from '../../src/chat/replyStyle';
import { allPersonalities, findPersonality, personalityBlock, BUILTIN_PERSONALITIES } from '../../src/chat/personalities';
import { seesImages } from '../../src/chat/vision';
import { chatToHtml, chatToMarkdown, mdToHtml, messageImages, visibleText } from '../../src/chat/exportChat';
import { exportFileName } from '../../src/chat/exportName';
import { cleanInlineEdit, inlineEditMessages } from '../../src/lib/inlineEdit';
import { isEditableRule, rulesSign } from '../../src/chat/rulesFiles';
import { exportChat, writeRules } from '../src/chatFiles';
import { imageSize, markdownToDocx } from '../src/tools/office';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v025-${p}-`)); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }));

const msg = (id: string, role: 'user' | 'assistant', content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, content, timestamp: '10:00', ...extra });
const chat = (messages: ChatMessage[], extra: Partial<ChatSession> = {}): ChatSession => ({ id: 'c1', title: 'Knee plan', model: 'gemma', updatedAt: '', category: 'General', ts: 1, messages, ...extra });
const four = () => [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello!'), msg('u2', 'user', 'Plan my week'), msg('a2', 'assistant', 'Monday: rest.')];

// A 2×1 red PNG.
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAHBAEAtZM3xQAAAABJRU5ErkJggg==', 'base64'));

describe('go back to here', () => {
  test('shows the chat up to the message, deletes nothing', () => {
    const s = chat(four());
    const at = rewindIndex(s.messages, 'a1')!;
    expect(at).toBe(2);
    expect(visibleMessages({ ...s, rewindAt: at }).map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(rewindIndex(s.messages, 'a2')).toBeNull(); // already the last one
    expect(visibleMessages({ ...s, rewindAt: 99 })).toHaveLength(4);
  });
  test('the next message starts a new version; the old part stays behind the arrows', () => {
    const ms = appendAfterRewind(four(), 2, [msg('u3', 'user', 'Plan my month'), msg('a3', 'assistant', 'Week 1…')]);
    expect(ms.map((m) => m.id)).toEqual(['u1', 'a1', 'u3', 'a3']);
    expect(ms[2].branch).toEqual(expect.objectContaining({ index: 1 }));
    expect(ms[2].branch!.list).toHaveLength(2);
    const back = switchBranch(ms, 2, -1);
    expect(back.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
  });
  test('without a rewind it simply appends', () => {
    expect(appendAfterRewind(four(), undefined, [msg('x', 'user', 'more')])).toHaveLength(5);
  });
});

describe('branch into a new chat', () => {
  test('copies the live path up to the message, with new ids and a link back', () => {
    const ms = appendAfterRewind(four(), 2, [msg('u3', 'user', 'Plan my month'), msg('a3', 'assistant', 'Week 1')]);
    const b = branchFrom(chat(ms, { folderId: 'f1', personalityId: 'p-coach', replyStyle: 'concise' }), 'u3')!;
    expect(b.messages!.map((m) => m.content)).toEqual(['Hi', 'Hello!', 'Plan my month']);
    expect(b.messages!.some((m) => m.branch)).toBe(false);
    expect(b.messages!.some((m) => ['u1', 'a1', 'u3'].includes(m.id))).toBe(false);
    expect(b.branchOf).toEqual({ id: 'c1', msgId: 'u3', title: 'Knee plan' });
    expect(b.title).toBe('Knee plan (branch)');
    expect(b).toEqual(expect.objectContaining({ folderId: 'f1', personalityId: 'p-coach', replyStyle: 'concise' }));
    expect(branchFrom(chat(four()), 'nope')).toBeNull();
  });
  test('the branch map lists places with versions and child chats', () => {
    const ms = appendAfterRewind(four(), 2, [msg('u3', 'user', 'Plan my month'), msg('a3', 'assistant', 'Week 1')]);
    expect(branchPoints(ms)).toEqual([{ msgId: 'u3', index: 2, versions: 2, current: 2, preview: 'Plan my month' }]);
    const kid = chat([], { id: 'c2', branchOf: { id: 'c1', msgId: 'u1', title: 'Knee plan' } });
    expect(childBranches([chat(ms), kid], 'c1').map((x) => x.id)).toEqual(['c2']);
  });
});

describe('projects (chat folders)', () => {
  test('Shift-click picks a range, Ctrl-click toggles one', () => {
    const order = ['a', 'b', 'c', 'd', 'e'];
    expect(selectChats(order, ['b'], 'b', 'd', 'range')).toEqual(['b', 'c', 'd']);
    expect(selectChats(order, ['b', 'c'], 'b', 'c', 'toggle')).toEqual(['b']);
    expect(selectChats(order, [], null, 'e', 'range')).toEqual(['e']);
  });
  test('moving several chats at once, and colours', () => {
    const list = [chat([], { id: 'a' }), chat([], { id: 'b' }), chat([], { id: 'c', folderId: 'x' })];
    expect(moveChats(list, ['a', 'c'], 'p').map((s) => s.folderId)).toEqual(['p', undefined, 'p']);
    expect(folderColour({ id: 'p', name: 'P', color: 'red' })).toBe('var(--c-red)');
    expect(folderColour(undefined)).toBe('var(--color-text-muted)');
  });
});

describe('export', () => {
  const s = chat([
    msg('u1', 'user', 'Show me a stretch', { images: ['aGVsbG8='], files: [{ name: 'knee.png', kind: 'image' }, { name: 'notes.pdf', kind: 'text' }] }),
    msg('a1', 'assistant', 'Here it is:\n\n- **Hold** 30 s\n\n```choices\n{"question":"More?","options":["Yes","No"]}\n```', { tools: [{ id: 't', label: 'Image', status: 'done', tool: 'image.generate', media: ['Images/2026-11/stretch.png'] }], sources: [{ n: 1, title: 'NHS', url: 'https://nhs.uk' }] }),
  ]);
  test('Markdown keeps text, pictures, files and sources, without the hidden option block', () => {
    const md = chatToMarkdown(s, { assistant: 'Lotus', date: new Date(2026, 10, 28) });
    expect(md).toContain('# Knee plan');
    expect(md).toContain('## You');
    expect(md).toContain('## Lotus');
    expect(md).toContain('![knee.png](data:image/png;base64,aGVsbG8=)');
    expect(md).toContain('![stretch.png](studio:Images/2026-11/stretch.png)');
    expect(md).toContain('_Attached: notes.pdf_');
    expect(md).toContain('1. [NHS](https://nhs.uk)');
    expect(md).not.toContain('```choices');
    expect(visibleText(s.messages[1])).not.toContain('More?');
    expect(messageImages(s.messages[1])).toEqual([{ name: 'stretch.png', src: 'studio:Images/2026-11/stretch.png' }]);
  });
  test('only the part you see is exported after going back', () => {
    expect(chatToMarkdown({ ...s, rewindAt: 1 }, { assistant: 'Lotus' })).not.toContain('## Lotus');
  });
  test('the page is self-contained HTML', () => {
    const html = chatToHtml(s, { assistant: 'Lotus' }, (src) => (src.startsWith('studio:') ? 'data:image/png;base64,QQ==' : src));
    expect(html).toContain('<h1>Knee plan</h1>');
    expect(html).toContain('<strong>Hold</strong>');
    expect(html).toContain('src="data:image/png;base64,QQ=="');
    expect(html).not.toContain('studio:');
    expect(mdToHtml('| a | b |\n|---|---|\n| 1 | <x> |')).toBe('<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>&lt;x&gt;</td></tr></table>');
    expect(mdToHtml('```\n<b>\n```')).toBe('<pre><code>&lt;b&gt;</code></pre>');
  });
  test('file names Windows accepts', () => {
    expect(exportFileName('What: a/b? "plan"...', 'md')).toBe('What a b plan.md');
    expect(exportFileName('   ', 'docx')).toBe('Chat.docx');
  });
  test('the core saves Markdown with its pictures beside it', async () => {
    const studio = tmp('studio');
    mkdirSync(join(studio, 'Images', '2026-11'), { recursive: true });
    writeFileSync(join(studio, 'Images', '2026-11', 'stretch.png'), PNG);
    const md = `${chatToMarkdown(s, { assistant: 'Lotus' })}\n![gone](studio:Images/2026-11/missing.png)\n`;
    const r = await exportChat(studio, { title: 'Knee plan', format: 'md', markdown: md }, new Date(2026, 10, 28));
    expect(r.path).toBe(join(studio, 'Exports', '2026-11', 'Knee plan.md'));
    expect(r.pictures).toBe(2);
    expect(r.missing).toBe(1);
    const saved = readFileSync(r.path, 'utf8');
    expect(saved).toContain('](Knee%20plan%20files/picture-');
    expect(saved).not.toContain('data:image');
    expect(readdirSync(join(studio, 'Exports', '2026-11', 'Knee plan files')).sort()).toEqual(['picture-1.png', 'picture-2.png']);
    const again = await exportChat(studio, { title: 'Knee plan', format: 'md', markdown: md }, new Date(2026, 10, 28));
    expect(again.file).toBe('Knee plan (2).md');
  });
  test('the core saves a Word document with the picture inside', async () => {
    const studio = tmp('studio');
    mkdirSync(join(studio, 'Images', '2026-11'), { recursive: true });
    writeFileSync(join(studio, 'Images', '2026-11', 'stretch.png'), PNG);
    const r = await exportChat(studio, { title: 'Knee plan', format: 'docx', markdown: chatToMarkdown(s, { assistant: 'Lotus' }) });
    expect(r.pictures).toBe(1); // the attached "picture" isn't a real image: Word gets its name instead
    expect(r.missing).toBe(1);
    const zip = unzipSync(new Uint8Array(readFileSync(r.path)));
    expect(Object.keys(zip).some((k) => k.startsWith('word/media/'))).toBe(true);
    const doc = strFromU8(zip['word/document.xml']);
    expect(doc).toContain('Hold');
    expect(doc).toContain('Knee plan');
    await expect(exportChat(studio, { title: 'x', format: 'md', markdown: '  ' })).rejects.toThrow('empty');
  });
  test('picture sizes from the file header', async () => {
    expect(imageSize(PNG)).toEqual({ w: 2, h: 1, type: 'png' });
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    const bin = await markdownToDocx('# T\n\n![x](k)\n\nText', 'T', {});
    expect(strFromU8(unzipSync(bin)['word/document.xml'])).toContain('[picture: x]');
  });
});

describe('reply style and personalities', () => {
  test('styles add their instruction; Normal adds nothing', () => {
    expect(REPLY_STYLES.map((r) => r.id)).toEqual(['normal', 'concise', 'explanatory', 'learning', 'proactive']);
    expect(replyStyleBlock('normal')).toBe('');
    expect(replyStyleBlock('concise')).toContain('concise');
    expect(replyStyleOf(undefined, 'learning')).toBe('learning');
    expect(replyStyleOf('proactive', 'learning')).toBe('proactive');
    expect(replyStyleOf(undefined, undefined)).toBe('normal');
  });
  test('ready-made personalities, yours replace a changed one', () => {
    expect(BUILTIN_PERSONALITIES.length).toBeGreaterThanOrEqual(5);
    const mine = [{ id: 'p-coach', name: 'Coach', prompt: 'Shout a lot.' }, { id: 'me', name: 'Mine', prompt: 'Be me.' }];
    const all = allPersonalities(mine);
    expect(all.filter((p) => p.id === 'p-coach')).toHaveLength(1);
    expect(findPersonality(mine, 'p-coach')!.prompt).toBe('Shout a lot.');
    expect(personalityBlock(findPersonality(mine, 'me'))).toContain('Personality for this chat (Mine): Be me.');
    expect(personalityBlock(findPersonality(mine, ''))).toBe('');
  });
});

describe('saved / commands', () => {
  test('{input} is filled in, or the text goes at the end', () => {
    expect(expandTemplate('Summarise:\n\n{input}', ' my text ')).toBe('Summarise:\n\nmy text');
    expect(expandTemplate('Be brief.', 'hello')).toBe('Be brief.\n\nhello');
    expect(expandTemplate('Be brief.', '')).toBe('Be brief.');
  });
  test('names are cleaned and can’t clash with commands', () => {
    expect(cleanTemplateName('/My Email!')).toBe('my-email');
    expect(templateNameProblem('a', [])).toContain('2 letters');
    expect(templateNameProblem('new', ['new'])).toContain('already');
    expect(templateNameProblem('mail', ['new'])).toBeNull();
    expect(allTemplates([{ ...BUILTIN_TEMPLATES[0], prompt: 'Mine' }]).find((t) => t.id === BUILTIN_TEMPLATES[0].id)!.prompt).toBe('Mine');
  });
});

describe('pictures to a model that can’t see', () => {
  test('built-in models: a vision file means yes', () => {
    expect(seesImages({ backend: 'builtin', model: 'a', builtinModels: [{ id: 'a', mmproj: 'mmproj.gguf' }] })).toBe(true);
    expect(seesImages({ backend: 'builtin', model: 'a', builtinModels: [{ id: 'a' }] })).toBe(false);
    expect(seesImages({ backend: 'builtin', model: 'qwen3.5-4b', builtinModels: [] })).toBe(true);
    expect(seesImages({ backend: 'builtin', model: 'unknown', builtinModels: [] })).toBeNull();
  });
  test('Ollama: its capabilities list, unknown when empty', () => {
    expect(seesImages({ backend: 'ollama', model: 'm', caps: ['completion', 'vision'] })).toBe(true);
    expect(seesImages({ backend: 'ollama', model: 'm', caps: ['completion'] })).toBe(false);
    expect(seesImages({ backend: 'ollama', model: 'm', caps: [] })).toBeNull();
    expect(seesImages({ backend: 'llamacpp', model: 'm' })).toBeNull();
  });
});

describe('rules files', () => {
  test('the sign names the rules in use', () => {
    const files = [{ rel: 'AGENTS.md', kind: 'rules' as const }, { rel: '.cursorrules', kind: 'rules' as const }, { rel: 'SOUL.md', kind: 'soul' as const }];
    expect(rulesSign(files, [])).toBe('Rules: 2 files');
    expect(rulesSign(files, ['.cursorrules'])).toBe('Rules: AGENTS.md');
    expect(rulesSign(files, ['.cursorrules', 'AGENTS.md'])).toBeNull();
  });
  test('only rules files, only inside the folder', () => {
    const root = tmp('rules');
    expect(isEditableRule('AGENTS.md')).toBe(true);
    expect(isEditableRule('.lotus/style.md')).toBe(true);
    expect(isEditableRule('src/index.ts')).toBe(false);
    const r = writeRules(root, 'AGENTS.md', '# Rules');
    expect(r.created).toBe(true);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Rules');
    expect(writeRules(root, 'AGENTS.md', '# Two').created).toBe(false);
    writeRules(root, '.cursor/rules/a.mdc', 'x');
    expect(existsSync(join(root, '.cursor', 'rules', 'a.mdc'))).toBe(true);
    expect(() => writeRules(root, '../AGENTS.md', 'x')).toThrow();
    expect(() => writeRules(root, 'package.json', 'x')).toThrow('only edits rules files');
    expect(() => writeRules(join(root, 'nope'), 'AGENTS.md', 'x')).toThrow('no longer there');
  });
});

describe('Ctrl+K inline editing', () => {
  test('asks for the selection only, with the text around it as context', () => {
    const m = inlineEditMessages('teh cat', 'fix spelling', 'Before. ', ' After.');
    expect(m[0].content).toContain('SELECTED text only');
    expect(m[1].content).toContain('<<<\nteh cat\n>>>');
    expect(m[1].content).toContain('Instruction: fix spelling');
  });
  test('strips wrappers the model adds and keeps the spaces around the selection', () => {
    expect(cleanInlineEdit('Here is the edited text:\n```\nthe cat\n```', ' teh cat ')).toBe(' the cat ');
    expect(cleanInlineEdit('<think>hmm</think>"the cat"', 'teh cat')).toBe('the cat');
    expect(cleanInlineEdit('<<<\nthe cat\n>>>', 'teh cat')).toBe('the cat');
  });
});

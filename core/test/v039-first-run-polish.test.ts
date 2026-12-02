import { describe, expect, test } from 'bun:test';
import { guessLanguage, SETUP_LANGUAGES } from '../../src/setup/language';
import { entryById } from '../../src/models/library';
import { VERSION } from '../src/server';

const read = (p: string) => Bun.file(new URL(p, import.meta.url)).text();

describe('0.39: first run asks your language', () => {
  test('the computer language is the starting guess', () => {
    expect(guessLanguage('pt-PT').id).toBe('pt-PT');
    expect(guessLanguage('pt_BR').id).toBe('pt-BR');
    expect(guessLanguage('pt').id).toBe('pt-BR');
    expect(guessLanguage('pt-AO').id).toBe('pt-PT');
    expect(guessLanguage('es-AR').id).toBe('es-MX');
    expect(guessLanguage('es-ES').id).toBe('es-ES');
    expect(guessLanguage('de-AT').id).toBe('de-DE');
    expect(guessLanguage('en-GB').id).toBe('en-GB');
    expect(guessLanguage('ja-JP').id).toBe('en-US');
    expect(guessLanguage(undefined).id).toBe('en-US');
  });
  test('every language has a real voice in the catalogue', () => {
    for (const l of SETUP_LANGUAGES) expect(entryById(l.voice)?.kind, l.id).toBe('voice');
  });
  test('setup speaks plain words and offers the island', async () => {
    const w = await read('../../src/components/setup/WelcomeSetup.tsx');
    expect(w).not.toContain('llama.cpp, stable-diffusion.cpp, sherpa-onnx');
    expect(w).toContain('Your language');
    expect(w).toContain('ariaLabel="Turn on the island"');
    const app = await read('../../src/App.tsx');
    expect(app).toContain('saveIsland({ enabled: st.island');
  });
});

describe('0.39: polish', () => {
  test('the island says what Work is doing and how far along', async () => {
    const WIN = { s: '../../src/work/store' };
    const m = await import(WIN.s) as any;
    expect(m.workActivityLabel({ label: 'Filming with AI', status: 'running', detail: 'Filming clip 1 of 3 · step 12 of 30 · about 2 min left' })).toBe('Filming clip 1 of 3 · step 12 of 30 · about 2 min left');
    expect(m.workActivityLabel({ label: 'Making a video', status: 'running', detail: 'Rendering · 4 of 15 s' })).toBe('Making a video · Rendering · 4 of 15 s');
    expect(m.workActivityLabel({ label: 'Making a video', status: 'done', detail: 'Rendering · 4 of 15 s' })).toBe('Making a video');
  });
  test('the core reports the app version, not 0.3.1', async () => {
    expect(VERSION).not.toBe('0.3.1');
    expect(await read('../scripts/build.ts')).toContain('LOTUSD_APP_VERSION=');
  });
  test('mode and tray buttons, and sidebar rows, have names', async () => {
    const p = await read('../../src/components/common/PromptBox.tsx');
    expect(p.match(/aria-label=\{label\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(await read('../../src/components/chat/ChatSidebar.tsx')).toContain("aria-label={`${s.title || 'New conversation'}");
  });
  test('a new chat starts with Web off', async () => {
    expect(await read('../../src/hooks/useChat.ts')).toContain('webSearch: false, ...extra');
  });
});

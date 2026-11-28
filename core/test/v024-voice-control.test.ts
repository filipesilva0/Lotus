// 0.24.2: one voice control (the mic) in the typing box on every page; no separate Talk button.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(import.meta.dir, '../../src', p), 'utf8');

describe('one voice control in the typing box', () => {
  const pages = {
    Chat: 'components/chat/Composer.tsx',
    Work: 'components/workspaces/WorkWorkspace.tsx',
    Images: 'components/workspaces/ImageWorkspace.tsx',
    Voice: 'components/voice/BuiltinVoice.tsx',
  };
  for (const [page, file] of Object.entries(pages)) {
    test(`${page} has the mic with talk in its menu`, () => {
      expect(read(file)).toMatch(/mic=\{<DictateButton talk=\{/);
    });
  }
  test('Work has no separate Talk button any more', () => {
    expect(read(pages.Work)).not.toContain("label={talk ? (vs === 'listening'");
  });
  test('the call talk is wired in App', () => {
    expect(read('App.tsx')).toContain('window.addEventListener(START_CALL_EVENT, call)');
  });
});

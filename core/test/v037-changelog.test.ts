// 0.37 (user, 2026-12-02): a changelog under the version in the app, and once after each update.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { changelogFrom, compareVersions, unseen } from '../../src/lib/changelog';

const dir = join(import.meta.dir, '../../release-notes');
const log = changelogFrom(Object.fromEntries(readdirSync(dir).map((f) => [`../../release-notes/${f}`, readFileSync(join(dir, f), 'utf8')])));

describe('changelog in the app', () => {
  test('every release note is read, newest first (0.10 after 0.9)', () => {
    expect(log.length).toBe(readdirSync(dir).filter((f) => f.endsWith('.md')).length);
    expect(compareVersions('0.36.0', '0.9.5')).toBeLessThan(0);
    const i = (v: string) => log.findIndex((e) => e.version === v);
    expect(i('0.36.0')).toBeLessThan(i('0.35.2'));
    expect(i('0.35.2')).toBeLessThan(i('0.9.5'));
    expect(log.find((e) => e.version === '0.36.0')!.text).toContain('Faster replies');
  });
  test('after an update: the versions since the one opened last; nothing on a first install', () => {
    expect(unseen(log, '0.36.0', '0.35.1').map((e) => e.version)).toEqual(['0.36.0', '0.35.2']);
    expect(unseen(log, '0.36.0', '0.36.0')).toEqual([]);
    expect(unseen(log, '0.36.0', null)).toEqual([]);
    expect(unseen(log, null, '0.35.0')).toEqual([]);
  });
});

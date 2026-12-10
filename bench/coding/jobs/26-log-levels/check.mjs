import { test, imp, read, assert } from '../../lib/kit.mjs';
const L = async (level) => (await imp('lib/logger.js')).createLogger(level ? { level } : undefined);
test('default level is info', async () => { const l = await L(); l.debug('a'); l.info('b'); l.warn('c'); l.error('d'); assert.deepEqual(l.lines, ['[INFO] b', '[WARN] c', '[ERROR] d']); });
test('debug level keeps everything', async () => { const l = await L('debug'); l.debug('x'); assert.deepEqual(l.lines, ['[DEBUG] x']); });
test('error level keeps only errors', async () => { const l = await L('error'); l.warn('x'); l.error('y'); assert.deepEqual(l.lines, ['[ERROR] y']); });
test('two loggers do not share lines', async () => { const a = await L(), b = await L(); a.info('1'); assert.equal(b.lines.length, 0); });
test('sync uses the right levels', async () => { const l = await L('debug'); const n = (await imp('lib/sync.js')).syncFiles([{ name: 'a', ok: true }, { name: 'b', ok: false }], l); assert.equal(n, 1); assert.deepEqual(l.lines, ['[DEBUG] checking 2 files', '[DEBUG] synced a', '[ERROR] could not sync b', '[INFO] sync finished: 1 of 2']); });
test('upload uses the right levels', async () => { const l = await L('info'); (await imp('lib/upload.js')).upload(50, 120, l); assert.deepEqual(l.lines, ['[INFO] upload of 50 MB starting', '[WARN] disk almost full']); });
test('old log function removed', () => { const t = read('lib/logger.js') ?? ''; return !/export\s+(function\s+log\b|const\s+(log|lines)\b)/.test(t) || 'old log() or lines still exported'; });

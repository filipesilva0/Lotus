// A stand-in for sd-cli in the 0.30 image tests: its --help lists the switches given in FAKE_HELP
// (painting over, seamless, upscale mode; 0.31 guides), FAKE_NO_AUTOFIT leaves out --auto-fit, it logs every call, and it writes a tiny PNG to -o,
// both for pictures and for `-M upscale`.
import { appendFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
if (a.includes('--help')) {
  process.stdout.write(`usage: sd-cli [options]\n  -M, --mode [img_gen, vid_gen, upscale, convert]\n  --max-vram <string>\n${process.env.FAKE_NO_AUTOFIT ? '' : '  --auto-fit on|off\n'}${process.env.FAKE_HELP ?? '  --mask <path>\n  --circular\n  --upscale-model <path>\n'}`);
  process.exit(0);
}
const val = (n: string) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(a)}\n`);
if (process.env.FAKE_FAIL) { process.stderr.write('error: something failed\n'); process.exit(1); }
const out = val('-o')!;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
if (val('-M') === 'upscale') {
  for (let t = 1; t <= 4; t++) process.stdout.write(`  |${'='.repeat(t)}>   | ${t}/4 - 0.10s/it\r`);
  writeFileSync(out, png);
  process.exit(0);
}
const steps = Number(val('--steps') ?? 4);
for (let s = 1; s <= steps; s++) process.stdout.write(`  |${'='.repeat(s)}>   | ${s}/${steps} - 0.10s/it\r`);
const n = Number(val('-b') ?? 1);
for (let i = 0; i < n; i++) writeFileSync(i === 0 ? out : out.replace(/\.png$/, `_${i + 1}.png`), png);

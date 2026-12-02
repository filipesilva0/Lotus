// 0.38 (critique #8): a video model in the picture menu, labelled FLUX.1; no live preview.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isVideoModelFile } from '../../src/models/imageProfiles';
import { previewSender, sdcppPreview } from '../src/engines/manager';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }));

describe('image menus only list image models', () => {
  test('video models are recognised by name', () => {
    for (const f of ['wan2.1_t2v_1.3B_fp16.safetensors', 'wan2.1_vace_1.3B_fp16.safetensors', 'Wan2.2-TI2V-5B-Q5_K_M.gguf', 'Wan2.2-T2V-A14B-LowNoise-Q4_K_M.gguf', 'ltx-video-2b-v0.9.safetensors', 'hunyuan_video_t2v_720p_bf16.safetensors', 'cogvideox_5b.safetensors'])
      expect(isVideoModelFile(f), f).toBe(true);
    for (const f of ['flux1-dev-fp8.safetensors', 'flux-2-klein-4b-Q4_0.gguf', 'z_image_turbo-Q4_K.gguf', 'juggernautXL_v9.safetensors', 'v1-5-pruned-emaonly.safetensors', 'Qwen_Image-Q4_K_M.gguf', 'swan_lake_lora.safetensors', undefined])
      expect(isVideoModelFile(f), String(f)).toBe(false);
  });
});

describe('live preview', () => {
  test('only builds that know the switches get them', () => {
    expect(sdcppPreview('  --preview {none,proj,tae,vae}  preview method\n  --preview-path <string>')).toBe(true);
    expect(sdcppPreview('  -o, --output OUTPUT')).toBe(false);
  });
  test('the preview file is sent when it changed, not more than about twice a second', () => {
    const d = mkdtempSync(join(tmpdir(), 'lotus-prev-')); dirs.push(d);
    const f = join(d, 'preview.png');
    const send = previewSender(f, 0);
    expect(send()).toBeUndefined();
    writeFileSync(f, Buffer.alloc(100, 1));
    const a = send();
    expect(a?.startsWith('data:image/png;base64,')).toBe(true);
    expect(send()).toBeUndefined();
    utimesSync(f, new Date(), new Date(Date.now() + 5000));
    expect(send()).toBeDefined();
    const slow = previewSender(f, 60_000);
    expect(slow()).toBeDefined();
    utimesSync(f, new Date(), new Date(Date.now() + 9000));
    expect(slow()).toBeUndefined();
  });
});

// 0.37 (critique #6): setup suggested FLUX.2 Klein 9B (personal use only) on 12-16 GB cards, and its
// "Quick" image model was a 16 GB download.
import { describe, expect, test } from 'bun:test';
import { entryById, IMAGE_CLASS_PICKS, licenceUse, suggest } from '../../src/models/library';

describe('image models suggested in setup', () => {
  test('every suggestion may be used for work', () => {
    for (const [c, picks] of Object.entries(IMAGE_CLASS_PICKS)) for (const id of Object.values(picks)) {
      expect(licenceUse(entryById(id)!.licence), `${c} ${id}`).not.toBe('non-commercial');
    }
    for (const v of [4, 6, 8, 10, 12, 16, 24, 32, 48]) for (const eng of ['builtin', 'comfyui'] as const) {
      expect(licenceUse(suggest('image', v, false, eng)!.licence), `${v} GB ${eng}`).not.toBe('non-commercial');
    }
  });
  test('"Quick" is also a small download, never bigger than "Balanced"', () => {
    for (const [c, p] of Object.entries(IMAGE_CLASS_PICKS)) {
      const q = entryById(p.quick)!.diskGb;
      expect(q, c).toBeLessThanOrEqual(entryById(p.balanced)!.diskGb);
      if (!/24|32|48|64/.test(c)) expect(q, c).toBeLessThan(10);
    }
  });
  test('a 12 GB card (RTX 3060) and a 16 GB card get the small Z-Image', () => {
    expect(suggest('image', 12)?.id).toBe('z-image-turbo-q4');
    expect(suggest('image', 16)?.id).toBe('z-image-turbo-q4');
  });
});

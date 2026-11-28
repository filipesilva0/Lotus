// 0.25: warn before sending pictures to a model that can't see them.
import { LIBRARY } from '../models/library';
import { prettyModelName } from '../models/names';

/**
 * true = the model reads pictures, false = it doesn't, null = Lotus can't tell (then it doesn't warn).
 *  builtin: an installed model has a vision file (mmproj) next to it.
 *  ollama:  Ollama lists "vision" among the model's capabilities.
 */
export function seesImages(o: { backend: string; model: string; builtinModels?: { id: string; mmproj?: string; entryId?: string }[]; caps?: string[] }): boolean | null {
  if (!o.model) return null;
  if (o.backend === 'builtin') {
    const m = o.builtinModels?.find((x) => x.id === o.model);
    if (m) return !!m.mmproj;
    const entry = LIBRARY.find((e) => e.id === o.model);
    return entry ? !!entry.vision : null;
  }
  if (o.backend === 'ollama') return o.caps && o.caps.length ? o.caps.includes('vision') : null;
  return null;
}

export const visionWarning = (model: string, n: number) =>
  `${prettyModelName(model)} can't see pictures, so it would only get the ${n === 1 ? 'file name' : 'file names'} of your ${n === 1 ? 'picture' : `${n} pictures`}. Pick a model marked Vision in the model menu, or send anyway.`;

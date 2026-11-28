// 0.30: a real gallery of every picture made. Search by words of the prompt, filter by model,
// show only favourites, and open any picture in its generation.

import React, { useMemo, useState } from 'react';
import { Search, Star, X } from 'lucide-react';
import { Empty, IconBtn, Select, TextInput, cx } from '../common/ui';
import { filterGallery, galleryItems, galleryModels, type GallerySession } from '../../images/edit';
import { prettyModelName } from '../../models/names';
import { CHECKER } from '../../images/canvas';

export const GalleryView: React.FC<{ sessions: GallerySession[]; onOpen: (sessionId: string, index: number) => void; onFavourite: (sessionId: string, imageId: string) => void; onClose: () => void }> = ({ sessions, onOpen, onFavourite, onClose }) => {
  const [q, setQ] = useState('');
  const [model, setModel] = useState('');
  const [favourites, setFavourites] = useState(false);
  const all = useMemo(() => galleryItems(sessions), [sessions]);
  const models = useMemo(() => galleryModels(all), [all]);
  const shown = useMemo(() => filterGallery(all, { q, model: model || undefined, favourites }), [all, q, model, favourites]);
  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-[var(--color-bg-panel)]" role="region" aria-label="Gallery">
      <div className="shrink-0 flex items-center gap-2 px-5 py-3 border-b border-[var(--sep)]">
        <h2 className="text-[15px] font-semibold mr-2">Gallery</h2>
        <div className="relative flex-1 max-w-[360px]">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
          <TextInput aria-label="Search by prompt" className="!pl-7" placeholder="Search by prompt" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="w-48"><Select aria-label="Filter by model" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">All models</option>
          {models.map((m) => <option key={m.model} value={m.model}>{prettyModelName(m.model)} ({m.count})</option>)}
        </Select></div>
        <button type="button" aria-pressed={favourites} onClick={() => setFavourites((f) => !f)}
          className={cx('h-7 px-2.5 inline-flex items-center gap-1.5 rounded-[6px] text-[12px] font-medium', favourites ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>
          <Star className="w-3.5 h-3.5" fill={favourites ? 'currentColor' : 'none'} />Favourites
        </button>
        <span className="ml-auto text-[12px] tabular-nums text-[var(--color-text-muted)]">{shown.length} of {all.length}</span>
        <IconBtn label="Close the gallery" onClick={onClose}><X className="w-4 h-4" /></IconBtn>
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        {!shown.length && <Empty title={all.length ? 'Nothing matches' : 'No pictures yet'} body={all.length ? 'Try other words, another model, or turn off Favourites.' : 'Pictures you make appear here.'} className="h-full" />}
        <ul className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))' }}>
          {shown.map(({ sessionId, index, image }) => (
            <li key={image.id} className="group relative">
              <button type="button" onClick={() => onOpen(sessionId, index)} className="block w-full aspect-square rounded-[10px] overflow-hidden shadow-[0_0_0_0.5px_var(--sep)] hover:shadow-[0_0_0_2px_var(--color-accent-fill)]"
                style={image.kind === 'nobg' ? CHECKER : undefined} title={image.prompt}>
                <img src={image.url} alt={image.prompt} loading="lazy" className={cx('w-full h-full', image.kind === 'nobg' || image.kind === 'grid' ? 'object-contain' : 'object-cover')} />
              </button>
              <button type="button" aria-label={image.favourite ? 'Remove from favourites' : 'Add to favourites'} aria-pressed={!!image.favourite} onClick={() => onFavourite(sessionId, image.id)}
                className={cx('absolute top-1.5 right-1.5 w-7 h-7 inline-flex items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm', image.favourite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}>
                <Star className="w-3.5 h-3.5" fill={image.favourite ? 'currentColor' : 'none'} />
              </button>
              <p className="mt-1 text-[12px] leading-snug line-clamp-2 text-[var(--color-text-muted)]">{image.note ? `${image.note} · ` : ''}{image.prompt}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

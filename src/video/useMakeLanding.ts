// (0.43) Videos made from the Create view finish in Work; this brings each one into its video project
// (footage, and the timeline when it is empty) and marks it done, failed or stopped. Runs while the
// Video page is open, so a video that finished while you were elsewhere lands when you come back.

import { useEffect, useRef } from 'react';
import type { Work } from '../work/store';
import { workArtifacts } from '../lib/agent';
import { copyFiles } from './editorApi';
import { makeStatus, pickResult, type Make } from './create';
import type { Project } from './project';

export function useMakeLanding(project: Project | null, work: Work, setProject: (fn: (p: Project) => Project) => void, onLanded: (file: string) => Promise<void>) {
  const landing = useRef(new Set<string>());
  useEffect(() => {
    if (!project) return;
    const pid = project.id;
    const patch = (id: string, p: Partial<Make>) => setProject((q) => (q.id !== pid ? q : { ...q, makes: (q.makes ?? []).map((x) => (x.workId === id ? { ...x, ...p } : x)) }));
    for (const m of project.makes ?? []) {
      if (m.state || landing.current.has(m.workId)) continue;
      const st = makeStatus(m, work.items.find((w) => w.id === m.workId), work.runningIds.includes(m.workId));
      if (st.state === 'failed') patch(m.workId, { state: 'failed', error: st.error });
      else if (st.state === 'stopped') patch(m.workId, { state: 'stopped' });
      else if (st.state === 'finishing') {
        landing.current.add(m.workId);
        void (async () => {
          try {
            const found = pickResult(await workArtifacts(m.workId), m.inputs);
            if (!found) { patch(m.workId, { state: 'failed', error: 'The job ended without a video. Open its steps to see why, or try again.' }); return; }
            const [name] = await copyFiles(m.workId, pid, [found]);
            if (!name) throw new Error('The video could not be copied into this project.');
            patch(m.workId, { state: 'done', file: name });
            await onLanded(name);
          } catch (e) { patch(m.workId, { state: 'failed', error: (e as Error).message }); } finally { landing.current.delete(m.workId); }
        })();
      }
    }
  }, [project?.id, project?.makes, work.items, work.runningIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
}

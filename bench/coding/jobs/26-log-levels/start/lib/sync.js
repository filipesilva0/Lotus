import { log } from './logger.js';

export function syncFiles(files) {
  log(`checking ${files.length} files`); // debug
  let done = 0;
  for (const f of files) {
    if (!f.ok) { log(`could not sync ${f.name}`); continue; } // error
    log(`synced ${f.name}`); // debug
    done++;
  }
  log(`sync finished: ${done} of ${files.length}`); // info
  return done;
}

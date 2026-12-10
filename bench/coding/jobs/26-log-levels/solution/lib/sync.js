export function syncFiles(files, logger) {
  logger.debug(`checking ${files.length} files`);
  let done = 0;
  for (const f of files) {
    if (!f.ok) { logger.error(`could not sync ${f.name}`); continue; }
    logger.debug(`synced ${f.name}`);
    done++;
  }
  logger.info(`sync finished: ${done} of ${files.length}`);
  return done;
}

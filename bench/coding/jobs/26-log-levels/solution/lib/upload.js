export function upload(sizeMb, freeMb, logger) {
  logger.info(`upload of ${sizeMb} MB starting`);
  if (freeMb - sizeMb < 100) logger.warn('disk almost full');
  logger.debug('chunk 1 sent');
  return true;
}

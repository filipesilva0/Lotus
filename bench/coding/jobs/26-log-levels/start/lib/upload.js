import { log } from './logger.js';

export function upload(sizeMb, freeMb) {
  log(`upload of ${sizeMb} MB starting`); // info
  if (freeMb - sizeMb < 100) log('disk almost full'); // warn
  log('chunk 1 sent'); // debug
  return true;
}

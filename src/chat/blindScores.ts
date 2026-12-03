// 0.41: the scoreboard for blind tests in Chat's Compare (and speed tests in Models). Same storage key the
// old Arena used, so earlier votes still count.
import { useEffect, useState } from 'react';
import { kv } from '../lib/store';
import type { BlindRecord } from './compare';

export const SCORES_KEY = 'lotus.arena.history.v1';
const EVENT = 'lotus:scores';
const MAX = 200;

export function readScores(): BlindRecord[] {
  try { const v = JSON.parse(kv.getItem(SCORES_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((r) => r && typeof r === 'object' && Array.isArray(r.results)) : []; } catch { return []; }
}

function write(list: BlindRecord[]) {
  try { kv.setItem(SCORES_KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* quota: the pick still counts in the chat */ }
  try { window.dispatchEvent(new Event(EVENT)); } catch { /* no window in tests */ }
}

/** Add (or replace, by id) one record, newest first. */
export function addScore(r: BlindRecord) { write([r, ...readScores().filter((x) => x.id !== r.id)]); }
export function clearScores() { write([]); }

/** The scoreboard, kept up to date while the page is open. */
export function useScores(): BlindRecord[] {
  const [list, setList] = useState<BlindRecord[]>(readScores);
  useEffect(() => { const on = () => setList(readScores()); window.addEventListener(EVENT, on); return () => window.removeEventListener(EVENT, on); }, []);
  return list;
}

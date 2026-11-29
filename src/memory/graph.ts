// 0.33: the memory map (Assistant → Memory → Map). Each memory is a dot; dots that share a topic word
// ("Porto", "RTX", "Python") hang off that topic, so what Lotus knows about one thing sits together.
// Pure and deterministic (same memories → same picture), unit-tested in core/test/v033-agents.test.ts.

import type { MemoryItem, MemoryTier } from '../types/lotus';

export interface GraphNode { id: string; kind: 'memory' | 'topic'; label: string; x: number; y: number; r: number; tier?: MemoryTier; weight: number }
export interface GraphEdge { from: string; to: string }
export interface MemoryGraph { nodes: GraphNode[]; edges: GraphEdge[]; topics: string[] }

// Words that say nothing about a topic ("user", "prefers", "likes").
const DULL = new Set(('the and for are but not you your with this that was what how can could would should have has had from they them then than there here about into just like ' +
  'please want need make does did its our out who why when where which will all any some one get got use uses using used me my is it to of in on a an be do so if or as at by we i ' +
  'user user\'s users prefers prefer likes like wants wanted works working work lives live always never also very more most much many often usually currently now new old ' +
  'his her him she he their there them being been were will would should might must says said asked asks thinks know knows chat note notes lotus').split(' '));

/** Topic words of a memory: longer words, lowercase, without filler. Proper nouns and numbers-with-letters count. */
export function topicWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of String(text ?? '').split(/[^\p{L}\p{N}+#.-]+/u)) {
    const w = raw.replace(/^[.-]+|[.-]+$/g, '').toLowerCase();
    if (w.length < 3 || DULL.has(w) || /^\d+$/.test(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

/** A small deterministic random number generator (so the map doesn't jump around between opens). */
function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 10_000) / 10_000; }; }
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

/**
 * Builds the map: topics are words that at least two memories share (the most shared first, at most
 * `maxTopics`); each memory links to its topics. Laid out with a simple force simulation in a
 * `width` × `height` box.
 */
export function buildMemoryGraph(memories: MemoryItem[], o: { width?: number; height?: number; maxTopics?: number; iterations?: number } = {}): MemoryGraph {
  const W = o.width ?? 800, H = o.height ?? 520;
  const words = new Map<string, string[]>();
  for (const m of memories) for (const w of topicWords(m.text)) words.set(w, [...(words.get(w) ?? []), m.id]);
  const topics = [...words.entries()].filter(([, ids]) => ids.length >= 2 && ids.length < Math.max(3, memories.length * 0.8))
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, o.maxTopics ?? 24).map(([w]) => w);
  const rand = rng(hash(memories.map((m) => m.id).join('|')) || 7);
  const nodes: GraphNode[] = [
    ...topics.map((t): GraphNode => ({ id: `t:${t}`, kind: 'topic', label: t, x: W / 2 + (rand() - 0.5) * W * 0.5, y: H / 2 + (rand() - 0.5) * H * 0.5, r: 5 + Math.min(10, words.get(t)!.length * 1.5), weight: words.get(t)!.length })),
    ...memories.map((m): GraphNode => ({ id: m.id, kind: 'memory', label: m.text, x: W / 2 + (rand() - 0.5) * W * 0.8, y: H / 2 + (rand() - 0.5) * H * 0.8, r: 6 + Math.min(6, (m.uses ?? 0)), tier: m.tier ?? 'long', weight: 1 })),
  ];
  const edges: GraphEdge[] = [];
  for (const t of topics) for (const id of words.get(t)!) edges.push({ from: `t:${t}`, to: id });
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const iters = o.iterations ?? (nodes.length > 120 ? 120 : 220);
  const vx = new Float64Array(nodes.length), vy = new Float64Array(nodes.length);
  for (let it = 0; it < iters; it++) {
    const cool = 1 - it / iters;
    // repel
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      let dx = a.x - b.x, dy = a.y - b.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) { dx = rand() - 0.5; dy = rand() - 0.5; d2 = 1; }
      const f = 1800 / d2;
      const d = Math.sqrt(d2);
      vx[i] += (dx / d) * f; vy[i] += (dy / d) * f; vx[j] -= (dx / d) * f; vy[j] -= (dy / d) * f;
    }
    // pull along edges
    for (const e of edges) {
      const i = idx.get(e.from)!, j = idx.get(e.to)!;
      const a = nodes[i], b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const f = (d - 70) * 0.02;
      vx[i] += (dx / d) * f; vy[i] += (dy / d) * f; vx[j] -= (dx / d) * f; vy[j] -= (dy / d) * f;
    }
    // gentle pull to the middle (memories with no topic float around the edge)
    for (let i = 0; i < nodes.length; i++) {
      vx[i] += (W / 2 - nodes[i].x) * 0.004; vy[i] += (H / 2 - nodes[i].y) * 0.004;
      const step = Math.min(18, Math.hypot(vx[i], vy[i])) * cool;
      const ang = Math.atan2(vy[i], vx[i]);
      nodes[i].x = Math.max(20, Math.min(W - 20, nodes[i].x + Math.cos(ang) * step));
      nodes[i].y = Math.max(20, Math.min(H - 20, nodes[i].y + Math.sin(ang) * step));
      vx[i] *= 0.5; vy[i] *= 0.5;
    }
  }
  for (const n of nodes) { n.x = Math.round(n.x); n.y = Math.round(n.y); }
  return { nodes, edges, topics };
}

/** The memories that hang off a topic, or the topics of a memory (what lights up on hover). */
export function neighbours(g: MemoryGraph, id: string): Set<string> {
  const out = new Set<string>([id]);
  for (const e of g.edges) { if (e.from === id) out.add(e.to); if (e.to === id) out.add(e.from); }
  return out;
}

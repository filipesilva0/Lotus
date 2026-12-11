const shuffleRandom = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

export function createGame(symbols, shuffle = shuffleRandom) {
  const deck = shuffle([...symbols, ...symbols]);
  const g = { cards: deck.map((symbol) => ({ symbol, faceUp: false, matched: false })), moves: 0, open: [], flip: (i) => flip(g, i) };
  return g;
}

function flip(g, i) {
  const c = g.cards[i];
  if (!c || c.matched || c.faceUp) return 'ignored';
  if (g.open.length === 2) { for (const k of g.open) g.cards[k].faceUp = false; g.open = []; }
  c.faceUp = true;
  g.open.push(i);
  if (g.open.length === 1) return 'first';
  g.moves++;
  const [a, b] = g.open.map((k) => g.cards[k]);
  if (a.symbol === b.symbol) { a.matched = b.matched = true; g.open = []; return 'match'; }
  return 'miss';
}

export function isWon(g) { return g.cards.every((c) => c.matched); }

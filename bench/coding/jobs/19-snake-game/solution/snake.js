const DIRS = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

export function createGame(width, height, random = Math.random) {
  const cx = Math.floor(width / 2), cy = Math.floor(height / 2);
  const g = {
    width, height, score: 0, over: false, dir: 'right', next: 'right',
    snake: [{ x: cx, y: cy }, { x: cx - 1, y: cy }, { x: cx - 2, y: cy }],
    food: null,
    placeFood() {
      const free = [];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (!g.snake.some((s) => s.x === x && s.y === y)) free.push({ x, y });
      g.food = free.length ? free[Math.floor(random() * free.length)] : null;
    },
    turn(d) {
      if (!DIRS[d]) return;
      const cur = DIRS[g.dir], nd = DIRS[d];
      if (cur.x + nd.x === 0 && cur.y + nd.y === 0) return;
      g.next = d;
    },
    step() {
      if (g.over) return;
      g.dir = g.next;
      const d = DIRS[g.dir], h = g.snake[0];
      const head = { x: h.x + d.x, y: h.y + d.y };
      const eats = g.food && head.x === g.food.x && head.y === g.food.y;
      const body = eats ? g.snake : g.snake.slice(0, -1);
      if (head.x < 0 || head.y < 0 || head.x >= width || head.y >= height || body.some((s) => s.x === head.x && s.y === head.y)) { g.over = true; return; }
      g.snake = [head, ...body];
      if (eats) { g.score += 1; g.placeFood(); }
    },
  };
  g.placeFood();
  return g;
}

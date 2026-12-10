// Ball: { x, y, dx, dy, r }. Paddle: { x, y, w, h } (x, y = top-left). World: { width, height }.
export function update(ball, paddle, world) {
  ball.x += ball.dx;
  ball.y += ball.dy;

  // walls
  if (ball.x + ball.r > world.width) { ball.x = world.width - ball.r; ball.dx = -ball.dx; }
  if (ball.x < 0) { ball.dx = -ball.dx; }
  if (ball.y < 0) { ball.dy = -ball.dy; }

  // paddle
  if (ball.y + ball.r >= paddle.y) {
    ball.y = paddle.y - ball.r;
    ball.dy = -Math.abs(ball.dy);
  }

  if (ball.y - ball.r > world.height) return 'lost';
  return 'ok';
}

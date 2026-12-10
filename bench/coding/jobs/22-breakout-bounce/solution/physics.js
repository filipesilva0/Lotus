// Ball: { x, y, dx, dy, r }. Paddle: { x, y, w, h } (x, y = top-left). World: { width, height }.
export function update(ball, paddle, world) {
  const prevBottom = ball.y + ball.r;
  ball.x += ball.dx;
  ball.y += ball.dy;

  // walls
  if (ball.x + ball.r > world.width) { ball.x = world.width - ball.r; ball.dx = -Math.abs(ball.dx); }
  if (ball.x - ball.r < 0) { ball.x = ball.r; ball.dx = Math.abs(ball.dx); }
  if (ball.y - ball.r < 0) { ball.y = ball.r; ball.dy = Math.abs(ball.dy); }

  // paddle: only when the ball comes down onto it and is over it
  const over = ball.x + ball.r >= paddle.x && ball.x - ball.r <= paddle.x + paddle.w;
  if (ball.dy > 0 && over && prevBottom <= paddle.y + paddle.h && ball.y + ball.r >= paddle.y) {
    ball.y = paddle.y - ball.r;
    ball.dy = -Math.abs(ball.dy);
  }

  if (ball.y - ball.r > world.height) return 'lost';
  return 'ok';
}

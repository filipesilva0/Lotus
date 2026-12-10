// Noughts and crosses. Board cells 0..8, left to right, top to bottom. null = empty.
export function newGame() {
  return { board: Array(9).fill(null), turn: 'X' };
}

export function winner(board) {
  const lines = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
    [0, 3, 6], [1, 4, 7], [2, 5, 8], // columns
    [0, 4, 8], [2, 4, 6], // diagonals
  ];
  for (const [a, b, c] of lines) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  }
  return null;
}

// 'X wins', 'O wins', 'draw' or 'playing'
export function status(game) {
  const w = winner(game.board);
  if (w) return `${w} wins`;
  if (game.board.every(Boolean)) return 'draw';
  return 'playing';
}

export function play(game, cell) {
  if (game.board[cell] || status(game) !== 'playing') return game;
  const board = [...game.board];
  board[cell] = game.turn;
  return { board, turn: game.turn === 'X' ? 'O' : 'X' };
}

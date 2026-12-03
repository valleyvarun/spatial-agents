// A quick win earns 100. At three minutes the win penalty and the credit for lasting
// longer in a lost game both reach their limits.
const SCORE = Object.freeze({ win: 100, slowWinLoses: 25, longLossEarns: 50, longGame: 180 });
export function scoreGame(win, duration) {
  const long = Math.min(duration, SCORE.longGame) / SCORE.longGame;
  return Math.round((win ? SCORE.win - SCORE.slowWinLoses * long : SCORE.longLossEarns * long) * 10) / 10;
}

export function heartbeatScores(levels, lost, neutralScore) {
  if (!levels.length) return [];
  const changes = levels.slice(1).map((level, beat) => level - levels[beat]);
  // Estimate the usual battery drain from changes within one percentage point of the median.
  const middle = changes.length ? [...changes].sort((a, b) => a - b)[Math.floor(changes.length / 2)] : 0;
  const steady = changes.filter((change) => Math.abs(change - middle) < 1);
  const usual = steady.length ? steady.reduce((sum, change) => sum + change, 0) / steady.length : 0;
  const score = (change) => (Math.abs(change - usual) < 1 || !usual ? neutralScore : Math.round(neutralScore * (1 + (change - usual) / Math.abs(usual))));
  return [neutralScore, ...changes.map(score), score(lost ? -levels.at(-1) : usual)];
}

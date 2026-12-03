import { config, FIRST_GAME } from './training-config.js';
import { listRecordings, loadWeights, readFile, saveWeights, user } from './cloud-store.js';

// Hosted training uses a fresh worker per run so its tensors and image buffers
// are released when training ends. The worker never receives the user's session.
export async function trainInBrowser({ player, games, shares }, onProgress) {
  const owner = user()?.id;
  if (!owner) throw new Error('The training session ended. Try training again.');
  const report = (progress, message) => onProgress({ state: 'running', progress, message });
  const checkOwner = () => {
    if (user()?.id !== owner) throw new Error('The browser session changed during training.');
  };
  report(0, 'Finding recorded games…');
  // train.py walks sorted folder names (game-10 precedes game-2). Keep that
  // order so percentage sliders retain the same heartbeats across recordings.
  const byFolder = (a, b) => String(a.game_number).localeCompare(String(b.game_number), 'en', { numeric: false });
  let rows = (await listRecordings(player, games)).sort(byFolder);
  if (!rows.length) throw new Error('No finished games in this range.');
  if (player === 'agent' && config.agent_training.with_human_games) {
    const human = await listRecordings('human', { from: FIRST_GAME });
    rows = rows.concat(human.sort(byFolder));
  }

  const recordings = [];
  for (const row of rows) {
    checkOwner();
    report(0.1 * recordings.length / rows.length, `Downloading game ${recordings.length + 1} of ${rows.length}…`);
    const archive = await readFile('recording', row);
    recordings.push({ player: row.player, game: row.game_number, archive });
  }
  checkOwner();
  report(0.1, 'Loading model weights…');
  const weights = await loadWeights();
  const worker = new Worker(new URL('./training-worker.js', import.meta.url), { type: 'module' });
  let trained;
  try {
    trained = await new Promise((resolve, reject) => {
      worker.onerror = (event) => reject(new Error(event.message || 'The browser training worker could not start.'));
      worker.onmessageerror = () => reject(new Error('Could not read the training worker response.'));
      worker.onmessage = ({ data }) => {
        if (user()?.id !== owner) return reject(new Error('The browser session changed during training.'));
        if (data.ready) worker.postMessage({ player, recordings, shares, weights });
        else if (data.error) reject(new Error(data.error));
        else if (data.weights) resolve(data.weights);
        else report(0.1 + 0.85 * data.progress, data.message);
      };
    });
  } finally {
    worker.terminate();
  }
  checkOwner();
  report(0.96, 'Saving trained weights…');
  await saveWeights(trained, owner);
  onProgress({ state: 'done', progress: 1, message: 'Saved trained weights' });
  return 'done';
}

import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase-config.js';
import { config } from './training-config.js';
import { editOutbox, pendingFor } from './cloud-outbox.js';

const host = location.hostname.toLowerCase().replace(/\.$/, '');
const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host);
export const hosted = typeof window !== 'undefined' && /^https?:$/.test(location.protocol) && !loopback;
export let client = null;
let currentUser = null;
export const user = () => currentUser;
let pendingSession;

export async function ensureTrainingUser() {
  if (!hosted || currentUser) return currentUser;
  if (!pendingSession) {
    // Two tabs opening Training together should use the same stored identity.
    const restoreOrCreate = async () => {
      const stored = dataOf(await client.auth.getSession());
      let session = stored.session;
      if (!session) {
        const result = await client.auth.signInAnonymously();
        if (result.error?.code === 'anonymous_provider_disabled' ||
            /anonymous.*disabled/i.test(result.error?.message ?? '')) {
          throw new Error('Guest training is unavailable. The site owner needs to enable anonymous sign-ins in Supabase Auth.');
        }
        session = dataOf(result).session;
      }
      if (!session?.user) throw new Error('Could not start a training session. Please try again.');
      updateSession(session);
      return currentUser;
    };
    const operation = navigator.locks
      ? navigator.locks.request(`spatial.guest.${SUPABASE_URL}`, restoreOrCreate)
      : restoreOrCreate();
    pendingSession = operation.finally(() => { pendingSession = null; });
  }
  return pendingSession;
}

export function notifyCloud(message) {
  window.dispatchEvent(new CustomEvent('cloudnotice', { detail: message }));
}

const files = {
  recording: { table: 'spatial_recordings', bucket: 'spatial-recordings', extension: 'zip', type: 'application/zip' },
  model: { table: 'spatial_model_versions', bucket: 'spatial-weights', extension: 'json', type: 'application/json' },
};
const pathFor = (kind, row) => `${row.owner_id}/${row.id}.${files[kind].extension}`;

function ownerId(expected) {
  if (!currentUser) throw new Error('Start a training session to access your saved games.');
  if (expected && currentUser.id !== expected) throw new Error('The training session changed. Reopen the browser profile that saved these games.');
  return currentUser.id;
}

function dataOf({ data, error }) {
  if (error) throw new Error(error.message || 'Supabase request failed.', { cause: error });
  return data;
}

function tableFor(kind, owner) {
  return client.from(files[kind].table).select('*').eq('owner_id', owner);
}

export async function listRecordings(player, { from = 0, to } = {}) {
  const owner = ownerId();
  const rows = [];
  let cursor;
  while (true) {
    ownerId(owner);
    let query = tableFor('recording', owner).eq('player', player).gte('game_number', from);
    if (to != null) query = query.lte('game_number', to);
    if (cursor) query = query.gt('id', cursor);
    const page = dataOf(await query.order('id').limit(100));
    if (!page.length) break;
    rows.push(...page);
    cursor = page.at(-1).id;
  }
  return rows.sort((a, b) => a.game_number - b.game_number || a.id.localeCompare(b.id));
}

export async function newestGame(player) {
  if (!currentUser) return null;
  const owner = ownerId();
  const key = `spatial.latest.${owner}.${player}`;
  const pending = await pendingFor(owner).catch(() => []);
  const numbers = pending.filter((entry) => entry.kind === 'recording' && entry.row.player === player)
    .map((entry) => entry.row.game_number);
  try {
    const rows = dataOf(await client.from(files.recording.table).select('game_number')
      .eq('owner_id', owner).eq('player', player).order('game_number', { ascending: false }).limit(1));
    if (rows.length) numbers.push(rows[0].game_number);
    try {
      if (rows.length) localStorage.setItem(key, String(rows[0].game_number));
      else localStorage.removeItem(key);
    } catch { /* Offline numbering can also use the upload queue. */ }
  } catch (error) {
    // An offline run still gets a UUID; two devices may independently choose the same display number.
    notifyCloud(`Using the last known game number. ${error.message}`);
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null) numbers.push(Number(saved));
    } catch { /* Private browsing can disable local storage. */ }
  }
  return numbers.length ? Math.max(...numbers) : null;
}

export async function readFile(kind, row) {
  ownerId(row.owner_id);
  return dataOf(await client.storage.from(files[kind].bucket).download(pathFor(kind, row)));
}

export async function loadWeights() {
  if (hosted && currentUser) {
    const owner = ownerId();
    const rows = dataOf(await tableFor('model', owner)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1));
    if (rows.length) return JSON.parse(await (await readFile('model', rows[0])).text());
  }
  const response = await fetch(new URL('../neural-network/weights.json', import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not load the starting weights (${response.status}).`);
  return response.json();
}

// Web Locks also serialize flushes and clears across tabs on the same device.
let lastOperation = Promise.resolve();
function exclusively(owner, work) {
  if (navigator.locks) return navigator.locks.request(`spatial.sync.${owner}`, work);
  const operation = lastOperation.then(work);
  lastOperation = operation.catch(() => {});
  return operation;
}

async function applyChange(entry) {
  const owner = ownerId(entry.owner);
  if (entry.kind === 'delete') {
    // Remove the listing first. A retry can finish removing files after a connection failure.
    for (let start = 0; start < entry.rows.length; start += 50) {
      const rows = entry.rows.slice(start, start + 50);
      ownerId(owner);
      dataOf(await client.from(files.recording.table).delete()
        .eq('owner_id', owner).in('id', rows.map((row) => row.id)));
      dataOf(await client.storage.from(files.recording.bucket).remove(rows.map((row) => pathFor('recording', row))));
    }
    return;
  }

  const { kind, row, blob } = entry;
  const { table, bucket, type } = files[kind];
  // An immutable UUID names this exact payload. A duplicate upload means a previous attempt got this far.
  const result = await client.storage.from(bucket).upload(pathFor(kind, row), blob, { contentType: type, upsert: false });
  if (result.error && !['Duplicate', 'ResourceAlreadyExists', 'KeyAlreadyExists'].includes(result.error.error)
    && !/already exists|duplicate/i.test(result.error.message)) dataOf(result);
  ownerId(owner);
  dataOf(await client.from(table).upsert(row, { onConflict: 'id', ignoreDuplicates: true }));
}

async function flush(owner, focusId) {
  let firstError;
  let focusedError;
  let count = 0;
  for (const entry of await pendingFor(owner)) {
    try {
      await applyChange(entry);
      await editOutbox({ remove: [entry.id] });
      count++;
    } catch (error) {
      firstError ??= error;
      if (entry.id === focusId) focusedError = error;
    }
  }
  window.dispatchEvent(new CustomEvent('syncpending', { detail: Boolean(firstError) }));
  if (firstError) {
    const error = focusedError ?? firstError;
    const message = `Sync pending on this device. Retry sync when connected. ${error.message}`;
    if (!focusId || focusedError) throw new Error(message, { cause: error });
    notifyCloud(message);
  }
  return count;
}

export async function retryUploads() {
  const owner = ownerId();
  return exclusively(owner, () => flush(owner));
}

async function save(kind, row, blob) {
  const owner = ownerId(row.owner_id);
  const entry = { id: row.id, kind, owner, row, blob, time: Date.now() };
  return exclusively(owner, async () => {
    try {
      await editOutbox({ put: entry });
    } catch {
      // A full or unavailable device store can still send a finished file immediately.
      await applyChange(entry);
      return;
    }
    await flush(owner, entry.id);
  });
}

export function saveRecording(row, zipBlob) {
  return save('recording', row, zipBlob);
}

export function saveWeights(weights, owner) {
  ownerId(owner);
  // A delayed retry of an old checkpoint must keep its original place in version history.
  const row = { owner_id: owner, id: crypto.randomUUID(), config, created_at: new Date().toISOString() };
  return save('model', row, new Blob([JSON.stringify(weights)], { type: files.model.type }));
}

export async function deleteRecordings(player, range) {
  const owner = ownerId();
  return exclusively(owner, async () => {
    const rows = await listRecordings(player, range);
    ownerId(owner);
    const queued = (await pendingFor(owner)).filter(({ kind, row }) => kind === 'recording'
      && row.player === player && row.game_number >= range.from && row.game_number <= range.to);
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { row } of queued) byId.set(row.id, row);
    if (!byId.size) return;
    const removal = { id: crypto.randomUUID(), kind: 'delete', owner, time: Date.now(), rows: [...byId.values()] };
    await editOutbox({ put: removal, remove: queued.map((entry) => entry.id) });
    await flush(owner, removal.id);
  });
}

function retryInBackground() {
  if (!currentUser || !navigator.onLine) return;
  retryUploads().then((count) => {
    if (count) notifyCloud('Pending changes synced.');
  }).catch((error) => notifyCloud(error.message));
}

function updateSession(session) {
  const previous = currentUser?.id;
  currentUser = session?.user ?? null;
  if (currentUser?.id === previous) return;
  // The SDK holds its auth lock during the notification. Start subsequent queries after it returns.
  setTimeout(() => {
    window.dispatchEvent(new CustomEvent('cloudauth', { detail: currentUser }));
    retryInBackground();
  }, 0);
}

if (hosted) {
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/supabase-2.120.0.js', import.meta.url).href;
    script.onload = resolve;
    script.onerror = () => reject(new Error('The Supabase client could not be loaded. Reload the page.'));
    document.head.append(script);
  });
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  const { data } = await client.auth.getSession();
  updateSession(data.session);
  client.auth.onAuthStateChange((_event, session) => updateSession(session));
  window.addEventListener('online', retryInBackground);
}

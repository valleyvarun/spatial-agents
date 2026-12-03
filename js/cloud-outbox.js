// Save finished recordings, trained weights and pending removals until Supabase acknowledges them.
let database;
function openOutbox() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('spatial-agents-cloud-outbox', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('changes', { keyPath: 'id' })
        .createIndex('owner', 'owner');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => { database = null; throw error; });
  return database;
}

export async function pendingFor(owner) {
  const db = await openOutbox();
  return new Promise((resolve, reject) => {
    const request = db.transaction('changes').objectStore('changes').index('owner').getAll(owner);
    request.onsuccess = () => resolve(request.result.sort((a, b) => a.time - b.time));
    request.onerror = () => reject(request.error);
  });
}

// Replacing queued uploads with a deletion uses one transaction, even if the browser closes.
export async function editOutbox({ put, remove = [] }) {
  const db = await openOutbox();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('changes', 'readwrite');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error('Local save interrupted.'));
    const store = transaction.objectStore('changes');
    for (const id of remove) store.delete(id);
    if (put) store.put(put);
  });
}

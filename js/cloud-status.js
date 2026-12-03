import { hosted, notifyCloud, retryUploads, user } from './cloud-store.js';

if (hosted) {
  const notice = document.getElementById('cloud-notice');
  const retry = document.getElementById('retry-sync');
  let owner = user()?.id;

  window.addEventListener('cloudnotice', ({ detail }) => {
    notice.textContent = detail;
    notice.hidden = !detail;
  });
  window.addEventListener('syncpending', ({ detail }) => { retry.hidden = !detail; });
  retry.addEventListener('click', async () => {
    retry.disabled = true;
    try {
      await retryUploads();
      notifyCloud('Pending changes synced.');
    } catch (error) {
      notifyCloud(error.message);
    } finally {
      retry.disabled = false;
    }
  });
  window.addEventListener('cloudauth', () => {
    // Release the previous visitor's in-memory weights and recording.
    if (owner && owner !== user()?.id) location.reload();
    owner = user()?.id;
  });
}

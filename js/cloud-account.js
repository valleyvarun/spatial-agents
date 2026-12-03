import { client, hosted, retryUploads, user } from './cloud-store.js';

if (hosted) setupAccount();

function setupAccount() {
  const byId = (id) => document.getElementById(id);
  const dialog = byId('cloud-account');
  const opener = byId('cloud-account-button');
  const message = byId('account-message');
  const form = byId('account-form');
  const password = byId('account-password');
  const notice = byId('cloud-notice');
  let owner = user()?.id;
  opener.hidden = false;

  function render() {
    const signedIn = Boolean(user());
    opener.textContent = signedIn ? 'Account' : 'Sign in';
    byId('account-info').textContent = signedIn
      ? `Signed in as ${user().email}. Your recordings and weights are private.`
      : 'Sign in to save recordings and model weights. Training runs in this browser.';
    for (const id of ['account-fields', 'account-login', 'account-register', 'account-guest']) byId(id).hidden = signedIn;
    for (const id of ['account-retry', 'account-logout']) byId(id).hidden = !signedIn;
  }

  function open() {
    render();
    message.textContent = '';
    if (!dialog.open) dialog.showModal();
  }
  opener.addEventListener('click', open);
  window.addEventListener('requestsignin', open);
  byId('account-close').addEventListener('click', () => dialog.close());
  byId('account-guest').addEventListener('click', () => {
    dialog.close();
    byId('mode-option-gameplay').click();
    byId('play-button').focus();
  });
  dialog.addEventListener('close', () => { password.value = ''; });
  window.addEventListener('cloudauth', () => {
    // Discard the previous account's in-memory weights and active run.
    if (owner && owner !== user()?.id) { location.reload(); return; }
    owner = user()?.id;
    render();
  });
  window.addEventListener('cloudnotice', ({ detail }) => {
    notice.textContent = detail;
    notice.hidden = !detail;
  });
  async function action(task) {
    const buttons = form.querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    message.textContent = '';
    try { await task(); }
    catch (error) { message.textContent = error.message || 'The request failed. Try again.'; }
    finally { for (const button of buttons) button.disabled = false; }
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const register = event.submitter === byId('account-register');
    const credentials = { email: byId('account-email').value.trim(), password: password.value };
    action(async () => {
      const { data, error } = register
        ? await client.auth.signUp({ ...credentials, options: { emailRedirectTo: new URL('./', location.href).href } })
        : await client.auth.signInWithPassword(credentials);
      if (error) throw error;
      password.value = '';
      if (data.session) dialog.close();
      else message.textContent = 'Check your email to confirm your account, then sign in here.';
    });
  });
  byId('account-logout').addEventListener('click', () => action(async () => {
    const { error } = await client.auth.signOut({ scope: 'local' });
    if (error) throw error;
    dialog.close();
  }));
  byId('account-retry').addEventListener('click', () => action(async () => {
    await retryUploads();
    message.textContent = 'Sync complete.';
  }));
  render();
}

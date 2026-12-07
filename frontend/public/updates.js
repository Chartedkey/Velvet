const invoke = window.__TAURI__?.core.invoke;
const element = id => document.getElementById(id);
let available;

async function refresh() {
  const status = await invoke('update_status');
  available = status.available;
  const busy = ['checking', 'downloading', 'installing'].includes(status.phase);
  element('installed').textContent = status.installed;
  element('available').textContent = available || '—';
  element('status').textContent = status.message;
  element('notes').textContent = status.notes || '';
  element('notes-section').hidden = !status.notes;
  element('check').disabled = busy || !status.configured;
  element('install').disabled = busy || !available;
  element('settings').hidden = !status.configured;
  element('save').disabled = busy;
  element('remove').disabled = busy;
  element('remove').hidden = !status.has_token;
  element('token-state').textContent = status.has_token
    ? 'GitHub Token сохранён в диспетчере учётных данных Windows.'
    : 'В публичном репозитории токен не требуется.';
  const progress = element('progress');
  progress.hidden = status.phase !== 'downloading';
  if (status.total) {
    progress.max = status.total;
    progress.value = status.received;
  } else progress.removeAttribute('value');
  if (!element('channel').dataset.loaded) {
    element('channel').value = status.channel;
    element('automatic').checked = status.automatic;
    element('channel').dataset.loaded = 'true';
  }
}

async function action(callback) {
  element('error').hidden = true;
  try {
    await callback();
    await refresh();
  } catch (issue) {
    element('error').textContent = typeof issue === 'string' ? issue : 'Операцию не удалось завершить.';
    element('error').hidden = false;
  }
}

if (invoke) {
  element('check').addEventListener('click', () => void action(() => invoke('check_now')));
  element('install').addEventListener('click', () => {
    if (available && window.confirm('Скачать и установить Velvet ' + available + '?')) {
      void action(() => invoke('install_update'));
    }
  });
  element('settings').addEventListener('submit', event => {
    event.preventDefault();
    void action(async () => {
      const field = element('token');
      await invoke('configure_updates', {
        channel: element('channel').value, automatic: element('automatic').checked, token: field.value.trim() || null,
      });
      field.value = '';
      await invoke('check_now');
    });
  });
  element('remove').addEventListener('click', () => void action(async () => {
    await invoke('remove_token');
    element('token').value = '';
    await invoke('check_now');
  }));
  void action(refresh);
  setInterval(() => { void refresh().catch(() => {}); }, 500);
} else {
  element('status').textContent = 'Обновления доступны в установленном Velvet для Windows.';
}

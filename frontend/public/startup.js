const params = new URLSearchParams(location.search);
const element = id => document.getElementById(id);
const invoke = window.__TAURI__?.core.invoke;
const questions = {
  new: 'Начать с пустой базы? Прежняя история не появится в ней. Существующие файлы базы не перезаписываются.',
  find: 'Выбери папку Velvet или Data. В текущую установку будет скопирована только база Velvet. Исходная папка сохранится.',
  restore: 'Выбери доверенную копию Velvet (.sqlite3). Будет восстановлена только база на момент создания копии. Модели и внешние файлы в неё не входят.',
};
let pending;
async function run(action) {
  const buttons = document.querySelectorAll('button');
  buttons.forEach(btn => btn.disabled = true);
  element('result').textContent = action === 'collect' ? 'Собираем журналы…' : 'Выполняем операцию…';
  try {
    element('result').textContent = await invoke('maintenance', { action });
  } catch (error) {
    element('result').textContent = typeof error === 'string' ? error : 'Операция доступна только в установленном Velvet.';
  } finally {
    buttons.forEach(btn => btn.disabled = false);
  }
}
document.querySelectorAll('[data-action]').forEach(button => {
  button.onclick = () => {
    const action = button.dataset.action;
    if (questions[action]) {
      pending = action;
      element('question').textContent = questions[action];
      element('confirmation').hidden = false;
      element('cancel').focus();
    } else {
      if (element('confirmation')) element('confirmation').hidden = true;
      run(action);
    }
  };
});
if (element('recovery')) {
  if (params.has('updating')) {
    element('title').textContent = 'Установка обновления';
    element('status').textContent = 'Резервная копия готова. Ход установки виден в окне обновлений Velvet.';
  } else if (params.has('error')) {
    element('title').textContent = 'Не удалось запустить Velvet';
    element('status').textContent = params.get('error');
    element('recovery').hidden = params.get('missing') !== '1';
    element('help').hidden = false;
  }
  element('confirm').onclick = () => {
    element('confirmation').hidden = true;
    run(pending);
  };
  element('cancel').onclick = () => { element('confirmation').hidden = true; };
} else if (invoke) {
  run('collect');
}

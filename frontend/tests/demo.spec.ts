import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function reset(page: Page) {
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Открыть демо' })).toBeVisible();
}

async function nav(page: Page, name: string) {
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
}

test('demo chat, cancellation, retry, gallery, memory and settings', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await reset(page);
  await page.screenshot({ path: '../docs/screenshots/welcome-1440x900.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  const field = page.getByRole('textbox', { name: 'Сообщение', exact: true });
  await field.fill('Расскажи о любимом кафе');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Остановить ответ' }).click();
  await expect(page.getByRole('status')).toContainText('Задача отменена');
  await page.getByRole('button', { name: 'Повторить ответ' }).click();
  await expect(page.getByText('Расскажешь ещё немного?', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Остановить ответ' })).toHaveCount(0);
  await page.screenshot({ path: '../docs/screenshots/chat-1440x900.png', animations: 'disabled' });

  await page.getByRole('button', { name: 'Иллюстрация из чата' }).click();
  await page.getByLabel('Описание сцены').fill('Вечерний город');
  await page.getByRole('button', { name: 'Создать демо-иллюстрацию' }).click();
  await expect(page.getByRole('img', { name: 'Вечерний город' })).toBeVisible();
  await nav(page, 'Галерея');
  await page.getByRole('button', { name: 'Избранное иллюстрации' }).first().click();
  await page.getByRole('button', { name: 'Избранное', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Открыть: Вечерний город' })).toBeVisible();
  await page.getByRole('button', { name: 'Открыть: Вечерний город' }).click();
  await expect(page.getByRole('link', { name: 'Экспорт' })).toHaveAttribute('download', '');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await nav(page, 'Чат');
  await expect(page.getByText('Иллюстрация удалена из галереи.')).toBeVisible();

  await nav(page, 'Память');
  await page.getByRole('button', { name: 'Закрепить', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Открепить' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Изменить' }).click();
  await page.getByLabel('Текст записи').fill('Книжный клуб по пятницам');
  await page.getByRole('button', { name: 'Сохранить запись' }).click();
  await expect(page.getByText('Книжный клуб по пятницам')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Удалить запись' }).click();
  await expect(page.getByText('Книжный клуб по пятницам')).toHaveCount(0);

  await nav(page, 'Профиль');
  await page.getByRole('textbox', { name: 'Характер', exact: true }).fill('Сдержанная и внимательная');
  await page.getByRole('button', { name: 'Сохранить персонажа' }).click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await nav(page, 'Настройки');
  await page.getByLabel('Профиль производительности').selectOption('eco');
  await expect(page.getByText('Условный бюджет демо-изображения 512 МиБ', { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Расскажи о любимом кафе', { exact: true })).toBeVisible();
  await nav(page, 'Настройки');
  await expect(page.getByLabel('Профиль производительности')).toHaveValue('eco');
  await page.getByRole('button', { name: 'Проверить устройство' }).click();
  await expect(page.getByText('Свободно на диске')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('manual wizard keeps draft and creates an adult character', async ({ page }) => {
  await reset(page);
  await page.getByRole('button', { name: 'Создать персонажа' }).click();
  await page.getByLabel('Имя', { exact: true }).fill('Мира');
  await page.getByLabel('Возраст').fill('26');
  await page.getByLabel('Приветствие').fill('Давай поговорим о книгах.');
  await page.reload();
  await page.getByRole('button', { name: 'Создать персонажа' }).click();
  await expect(page.getByLabel('Имя', { exact: true })).toHaveValue('Мира');
  await page.getByRole('button', { name: 'Предпросмотр' }).click();
  await expect(page.getByRole('heading', { name: 'Мира, 26' })).toBeVisible();
  await page.getByRole('button', { name: 'Сохранить персонажа' }).click();
  await expect(page.getByRole('heading', { name: 'Мира', exact: true })).toBeVisible();
});

test('reference wizard validates uploads and studio reports demo OOM', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await reset(page);
  await page.getByRole('button', { name: 'Создать персонажа' }).click();
  await page.getByRole('button', { name: 'Фото и описание' }).click();
  await page.getByLabel('Имя', { exact: true }).fill('София');
  await page.getByLabel('Внешность').fill('Тёмные волосы, взрослый персонаж');
  await page.getByLabel('Приветствие').fill('Как насчёт кофе?');
  await page.getByLabel('Подтверждаю право использования', { exact: false }).check();
  await page.getByLabel('Добавить фото').setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not PNG') });
  await expect(page.getByRole('alert')).toContainText('Изображение не удалось прочитать');
  await page.getByLabel('Добавить фото').setInputFiles({
    name: 'fictional.webp', mimeType: 'image/webp', buffer: await readFile('public/portrait.webp'),
  });
  await expect(page.getByRole('img', { name: 'Референс' })).toBeVisible();
  await page.getByRole('button', { name: 'Предпросмотр' }).click();
  await page.getByRole('button', { name: 'Сохранить персонажа' }).click();
  await expect(page.getByRole('img', { name: 'Локальный референс' })).toBeVisible();
  await page.screenshot({ path: '../docs/screenshots/chat-1280x720.png', animations: 'disabled' });
  await nav(page, 'Студия');
  await page.getByLabel('Описание сцены').fill('Кофе у окна');
  await page.getByLabel('Симулировать нехватку VRAM').check();
  await page.getByRole('button', { name: 'Создать демо-иллюстрацию' }).click();
  await expect(page.getByRole('alert')).toContainText('недостаточно VRAM');
  await page.getByRole('button', { name: 'Закрыть уведомление' }).click();
  await page.getByLabel('Симулировать нехватку VRAM').uncheck();
  await page.screenshot({ path: '../docs/screenshots/studio-1280x720.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Создать демо-иллюстрацию' }).click();
  await expect(page.getByRole('status')).toContainText('сохранена в галерее');
});

test('advanced persona editor preserves settings and switches isolated profiles', async ({ page }) => {
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  await nav(page, 'Профиль');
  const prompt = page.getByRole('textbox', { name: 'System Prompt' });
  await prompt.fill('Обсуждай книги и прогулки.\nГовори спокойно и внимательно.');
  await page.getByRole('textbox', { name: 'Краткое описание' }).fill('Собеседница из книжного клуба');
  const profileTabs = page.getByLabel('Разделы профиля');
  const save = page.getByRole('button', { name: 'Сохранить персонажа' });
  await save.click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await page.locator('.view-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: '../docs/screenshots/persona-personality.png', animations: 'disabled' });

  await profileTabs.getByRole('button', { name: 'Внешность' }).click();
  const appearance = page.getByRole('textbox', { name: 'Appearance Prompt' });
  await appearance.fill('Взрослый вымышленный персонаж с тёмными волосами');
  await page.getByRole('textbox', { name: 'Visual Style Prompt' }).fill('Мягкое освещение в книжном кафе');
  await page.getByLabel('Подтверждаю право использования', { exact: false }).check();
  await page.getByLabel('Добавить фото').setInputFiles({
    name: 'fictional.webp', mimeType: 'image/webp', buffer: await readFile('public/portrait.webp'),
  });
  await page.getByRole('combobox', { name: 'Аватар', exact: true }).selectOption({ label: 'Референс 1' });
  await page.getByLabel('Подтверждаю изменения ключевых полей профиля').check();
  await save.click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await page.locator('.view-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: '../docs/screenshots/persona-appearance.png', animations: 'disabled' });

  await profileTabs.getByRole('button', { name: 'Модели' }).click();
  await page.getByLabel('Языковая модель').selectOption('mock_chat');
  await page.getByLabel('Графическая модель').selectOption('mock_image');
  await page.getByLabel('Workflow').selectOption('mock_scene');
  await page.getByLabel('Temperature').fill('0.4');
  await page.getByLabel('Context Length').fill('8192');
  await save.click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await page.locator('.view-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: '../docs/screenshots/persona-models.png', animations: 'disabled' });

  await profileTabs.getByRole('button', { name: 'Память' }).click();
  await page.getByLabel('Использовать память в ответах').uncheck();
  await save.click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await page.locator('.view-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: '../docs/screenshots/persona-memory.png', animations: 'disabled' });

  const select = page.getByLabel('Активный персонаж');
  const original = await select.inputValue();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Экспорт JSON' }).click();
  const download = await downloadEvent;
  const exported = await readFile(await download.path());
  expect(JSON.parse(exported.toString()).system_prompt).toContain('\n');
  await page.getByRole('button', { name: 'Дублировать' }).click();
  await expect(page.getByLabel('Активный персонаж').locator('option:checked')).toHaveText('Алиса (копия)');
  await nav(page, 'Память');
  await expect(page.getByText('Нет записей в этой категории')).toBeVisible();
  await nav(page, 'Профиль');
  await page.getByLabel('Активный персонаж').selectOption(original);
  await expect(prompt).toHaveValue('Обсуждай книги и прогулки.\nГовори спокойно и внимательно.');

  await page.getByLabel('Импорт JSON').setInputFiles({
    name: 'persona.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...JSON.parse(exported.toString()), name: 'Мира', chat_model_id: 'missing_chat' })),
  });
  await expect(page.getByLabel('Активный персонаж').locator('option:checked')).toHaveText('Мира');
  await profileTabs.getByRole('button', { name: 'Модели' }).click();
  await expect(page.getByRole('alert')).toContainText('Отсутствует в реестре');
  await page.reload();
  await nav(page, 'Профиль');
  await profileTabs.getByRole('button', { name: 'Модели' }).click();
  await expect(page.getByLabel('Context Length')).toHaveValue('8192');
  await expect(page.getByLabel('Активный персонаж').locator('option:checked')).toHaveText('Мира');
  await page.getByRole('button', { name: 'Новый персонаж' }).click();
  await page.getByLabel('Имя нового персонажа').fill('Нина');
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.getByLabel('Активный персонаж').locator('option:checked')).toHaveText('Нина');
});

test('engine settings display detection, API feedback and import cancellation', async ({ page }) => {
  const ollama = {
    path: 'D:\\Программы\\Ollama', target: 'D:\\Папка Velvet\\Engines\\Ollama', version: '0.9.4',
    endpoint: 'http://127.0.0.1:11434/api/version', status: 'detected',
  };
  const comfyui = {
    path: null, target: 'D:\\Папка Velvet\\Engines\\ComfyUI', version: null,
    endpoint: 'http://127.0.0.1:8188/system_stats', status: 'unconfigured',
  };
  let operation: { kind: string; action: string; cancellable: boolean } | null = null;
  let stopImport: () => void = () => {};
  await page.route('**/api/v1/engines', route => route.fulfill({ json: { enabled: true, engines: { ollama, comfyui }, operation } }));
  await page.route('**/api/v1/engines/ollama/discover', route => {
    expect(route.request().method()).toBe('POST');
    ollama.status = 'connected';
    return route.fulfill({ json: { message: 'Ollama подключён. Перезапустите Ollama.' } });
  });
  await page.route('**/api/v1/engines/ollama/probe', route => route.fulfill({ json: { version: '0.9.4' } }));
  await page.route('**/api/v1/engines/comfyui/probe', route => route.fulfill({ status: 409, json: { message: 'Локальный API недоступен.' } }));
  await page.route('**/api/v1/engines/comfyui/install', async route => {
    operation = { kind: 'comfyui', action: 'install', cancellable: true };
    await new Promise<void>(resolve => { stopImport = resolve; });
    operation = null;
    await route.fulfill({ status: 409, json: { message: 'Импорт ComfyUI отменён. Временные файлы удалены.' } });
  });
  await page.route('**/api/v1/engines/cancel', route => {
    stopImport();
    return route.fulfill({ json: { message: 'Отменяем импорт…' } });
  });
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  await nav(page, 'Настройки');
  const panel = page.getByRole('region', { name: 'Управление движками' });
  const ollamaCard = panel.getByRole('group', { name: 'Ollama', exact: true });
  const comfyCard = panel.getByRole('group', { name: 'ComfyUI', exact: true });
  await expect(ollamaCard.getByText('D:\\Программы\\Ollama', { exact: true })).toBeVisible();
  await ollamaCard.getByRole('button', { name: 'Подключить найденный' }).click();
  await expect(ollamaCard.getByText('Подключён', { exact: true })).toBeVisible();
  await ollamaCard.getByRole('button', { name: 'Проверить API' }).click();
  await expect(ollamaCard.getByRole('status')).toContainText('API доступен');
  await comfyCard.getByRole('button', { name: 'Проверить API' }).click();
  await expect(comfyCard.getByRole('alert')).toContainText('Локальный API недоступен');
  await comfyCard.getByRole('button', { name: 'Выбрать архив .7z' }).click();
  await panel.getByRole('button', { name: 'Отменить импорт' }).click();
  await expect(panel.getByRole('alert')).toContainText('Импорт ComfyUI отменён');
  await expect(comfyCard.getByRole('button', { name: 'Выбрать архив .7z' })).toBeEnabled();
});

test('desktop journal actions keep archives and require confirmation for cleanup', async ({ page }) => {
  const calls: string[] = [];
  await page.route('**/api/v1/storage', route => route.fulfill({ json: {
    root: 'D:\\Velvet', folders: {}, free_bytes: 1000000000, can_open: true,
  } }));
  await page.route('**/api/v1/desktop/logs/**', route => {
    expect(route.request().method()).toBe('POST');
    calls.push(route.request().url().split('/logs/')[1]);
    return route.fulfill({ json: { message: 'Архив ZIP сохранён.' } });
  });
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  await nav(page, 'Настройки');
  await page.getByRole('button', { name: 'Собрать журналы' }).click();
  await expect(page.getByText('Архив ZIP сохранён.')).toBeVisible();
  await page.getByRole('button', { name: 'Открыть папку журналов' }).click();
  const clear = page.getByRole('button', { name: 'Очистить журналы' });
  page.once('dialog', dialog => dialog.dismiss());
  await clear.click();
  expect(calls).toEqual(['collect', 'open']);
  page.once('dialog', dialog => dialog.accept());
  await clear.click();
  await expect.poll(() => calls).toEqual(['collect', 'open', 'clear?confirmed=true']);
});

test('startup error, maintenance and recovery work without a running API', async ({ page }) => {
  const calls: string[] = [];
  await page.exposeFunction('recordMaintenance', (name: string) => calls.push(name));
  await page.addInitScript(() => {
    Object.assign(window, { __TAURI__: { core: { invoke: async (method: string, args: { action: string }) => {
      if (method !== 'maintenance') throw Error();
      await (window as unknown as { recordMaintenance: (name: string) => Promise<void> }).recordMaintenance(args.action);
      return 'Операция завершена';
    } } } });
  });
  await page.route('**/api/**', route => route.abort());
  await page.goto('/starting.html?updating=1');
  await expect(page.getByRole('heading', { name: 'Установка обновления' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Создать новую базу' })).toBeHidden();
  await page.goto('/starting.html?error=Сохранённая+база+Velvet+недоступна.&missing=1');
  await expect(page.getByText('Сохранённая база Velvet недоступна.')).toBeVisible();
  const create = page.getByRole('button', { name: 'Создать новую базу' });
  await create.click();
  await page.getByRole('button', { name: 'Отмена' }).click();
  expect(calls).toHaveLength(0);
  for (const label of ['Найти хранилище', 'Восстановить из копии', 'Создать новую базу']) {
    await page.getByRole('button', { name: label }).click();
    await page.getByRole('button', { name: 'Подтвердить' }).click();
    await expect(page.getByText('Операция завершена')).toBeVisible();
  }
  await page.goto('/starting.html?error=Занято');
  await expect(create).toBeHidden();
  await page.getByRole('button', { name: 'Собрать журналы' }).click();
  await expect(page.getByText('Операция завершена')).toBeVisible();
  await page.goto('/support.html');
  await expect(page.getByText('Операция завершена')).toBeVisible();
  expect(calls).toEqual(['find', 'restore', 'new', 'collect', 'collect']);
});

test('engine catalogs separate local files, API visibility and saved Ollama selection', async ({ page }) => {
  const local = { path: 'D:\\Velvet', status: 'connected', owned: false };
  let preferences = { auto_start: true, stop_on_exit: true, selection: null as string | null };
  await page.route('**/api/v1/engines', route => route.fulfill({ json: {
    enabled: true, operation: null, preferences, engines: { ollama: local, comfyui: local },
  } }));
  await page.route('**/api/v1/engines/preferences', route => {
    preferences = route.request().postDataJSON();
    return route.fulfill({ json: preferences });
  });
  const name = 'hf.co/example/local-GGUF:Q4_K_M';
  await page.route('**/api/v1/engines/ollama/models', route => route.fulfill({ json: {
    version: '0.1.0', catalog: { models: [{ name, bytes: 2048, loaded: false, quantization: 'Q4_K_M' }], skipped: 0 },
  } }));
  for (const action of ['scan', 'models']) {
    const checked = action === 'models';
    await page.route('**/api/v1/engines/comfyui/' + action, route => route.fulfill({ json: {
      catalog: { root: 'D:\\Velvet\\Models', groups: [{
        directory: 'Text_Encoders', checked, incomplete: false,
        files: [{ name: 'nested/encoder.safetensors', bytes: 1234, visible: checked ? true : null }],
      }] },
    } }));
  }
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  await nav(page, 'Настройки');
  const panel = page.getByRole('region', { name: 'Управление движками' });
  const ollama = panel.getByRole('group', { name: 'Ollama', exact: true });
  const comfy = panel.getByRole('group', { name: 'ComfyUI', exact: true });
  const autoStart = panel.getByLabel('Запускать подключённый движок');
  const stopComfy = panel.getByLabel('Останавливать ComfyUI перед подготовкой промта');
  await expect(stopComfy).toBeChecked();
  await stopComfy.click();
  await expect(stopComfy).not.toBeChecked();
  await stopComfy.click();
  await expect(stopComfy).toBeChecked();
  await autoStart.click();
  await expect(autoStart).not.toBeChecked();
  await expect(stopComfy).toBeDisabled();
  await expect(stopComfy).not.toBeChecked();
  await ollama.getByText('Показать модели').click();
  await expect(ollama.getByText('Внешний сервер')).toBeVisible();
  await expect(ollama.getByText('Остановить', { exact: true })).toBeDisabled();
  await ollama.getByRole('radio', { name }).click();
  await expect.poll(() => preferences.selection).toBe(name);
  expect(preferences.auto_start).toBe(false);
  await comfy.getByText('Проверить папки без запуска').click();
  await comfy.getByText(/Text_Encoders/).click();
  await expect(comfy.getByText('nested/encoder.safetensors')).toBeVisible();
  await expect(comfy.getByText('На диске')).toBeVisible();
  await comfy.getByText('Обновить список моделей').click();
  await expect(comfy.getByText('Без сверки с API', { exact: false })).toHaveCount(0);
  if (!await comfy.locator('details[open]').count()) await comfy.locator('summary').click();
  await expect(comfy.getByText('Имя найдено в API')).toBeVisible();
  await page.route('**/api/v1/engines/ollama/find*', route=>route.fulfill({json:{
    scan:'test',source:'source',target:'target',reserve:100,free:600,
    models:[{id:'one',name,bytes:500,exists:true,missing:{}},{name:'broken',issue:'Нет файла'}],
  }}));
  await page.route('**/api/v1/engines/ollama/import',route=>{
    expect(route.request().postDataJSON()).toEqual({scan:'test',ids:['one']});
    return route.fulfill({json:{count:1}});
  });
  await ollama.getByText('Найти и импортировать модели Ollama').click();
  await expect(ollama.getByLabel(/broken/)).toBeDisabled();
  await ollama.getByLabel(/уже в Velvet/).check();
  page.once('dialog',d=>d.accept());
  await ollama.getByText('Проверить и импортировать · 1').click();
  await expect(ollama.getByText(/Модели доступны в Ollama/)).toBeVisible();
  await expect(ollama.getByRole('radio', { name })).toBeChecked();
});

test('lab keeps local tests separate, streams a response and controls retention', async ({ page }) => {
  const name = 'hf.co/example/test-GGUF:Q4_K_M';
  let preferences = { auto_start: true, stop_on_exit: true, selection: null as string | null, keep_alive: 120, monitor: true };
  const prompts: { model: string; messages: { role: string; content: string }[] }[] = [];
  await page.route('**/api/v1/lab/ollama/notes',route=>{
    const row=route.request().postDataJSON();
    return route.fulfill({json:row?{[row.key]:row.text}:{}});
  });
  let released = false;
  await page.route('**/api/v1/lab', route => route.fulfill({ json: {
    enabled: true, preferences, state: 'idle', waiting: 0, queue: [], owned: { ollama: true, comfyui: false },
    ram_total: 65536, ram_free: 45000, cpu: 7, disk_free: 270000, vram_reserve: 1024, ram_reserve: 8192,
    gpu: { source: 'nvml', total: 12288, free: 10240, temperature: 43, load: 5, name: 'NVIDIA · тест', driver: 'тест', cuda_driver: '12.8' },
  } }));
  await page.route('**/api/v1/engines/preferences', route => {
    preferences = route.request().postDataJSON();
    return route.fulfill({ json: preferences });
  });
  await page.route('**/api/v1/engines/ollama/models', route => route.fulfill({ json: {
    catalog: { models: [{ name, bytes: 5368709120, quantization: 'Q4_K_M' }] },
  } }));
  await page.route('**/api/v1/lab/text', route => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'lab1' } });
  });
  await page.route('**/api/v1/lab/jobs/lab1/events', route => route.fulfill({
    contentType: 'text/event-stream',
    body: ['running', 'completed'].map(status => 'data: ' + JSON.stringify({
      status, phase: status, text: status === 'completed' ? 'Ответ тестового сервера' : 'Ответ',
      metrics: { gpu_mib: 4096, ram_mib: 1024, limited: true, tokens_s: 25, tokens: 10, peak_vram: 5010, peak_ram: 20000 },
    }) + '\n\n').join(''),
  }));
  await page.route('**/api/v1/lab/jobs/lab1', route => route.fulfill({ json: { deleted: true } }));
  await page.route('**/api/v1/lab/recover', route => {
    released = true;
    return route.fulfill({ json: { released } });
  });
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  await nav(page, 'Тестирование ИИ');
  const area = page.locator('.lab');
  await expect(area.getByText('NVIDIA · тест')).toBeVisible();
  await page.screenshot({path: '../docs/screenshots/lab-overview.png'});
  const memory = area.getByLabel('Память Ollama');
  await expect(memory).toHaveValue('gpu');
  await memory.selectOption('hybrid');
  await expect(memory).toHaveValue('hybrid');
  await expect(area.getByText(/Часть модели работает/)).toBeVisible();
  await area.getByText('Движки и память').locator('..').screenshot({path: '../docs/screenshots/ollama-memory.png'});
  await area.getByLabel('Хранить модель').selectOption('300');
  await expect(area.getByLabel('Хранить модель')).toHaveValue('300');
  await area.getByText('Проверить заново').click();
  await expect.poll(() => released).toBe(true);
  await area.getByLabel('Монитор в боковом меню').click();
  await expect(page.locator('.lab-monitor')).toHaveCount(0);
  await area.getByRole('button', { name: 'Текст', exact: true }).click();
  await area.getByText('Обновить модели').click();
  await area.getByLabel('Модель Ollama').selectOption(name);
  await expect.poll(() => preferences.selection).toBe(name);
  expect(preferences.keep_alive).toBe(300);
  expect(preferences).toMatchObject({ollama_ram:true});
  const input = area.getByLabel('Тестовое сообщение');
  await area.getByLabel(/Продолжать ответ при достижении лимита/).check();
  await input.fill('Отдельное сообщение');
  await input.press('Enter');
  await expect(area.getByText('Ответ тестового сервера')).toBeVisible();
  await expect(area.getByText('25 ток/с')).toBeVisible();
  await expect(area.getByText('В RAM · оценка')).toBeVisible();
  expect(prompts[0].model).toBe(name);
  expect(prompts[0]).toMatchObject({auto_continue:true});
  await page.screenshot({path: '../docs/screenshots/lab-text.png'});
  await input.fill('Продолжение');
  await input.press('Enter');
  await expect.poll(() => prompts.length).toBe(2);
  expect(prompts[1].messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
  await area.getByText('Повторить', { exact: true }).click();
  await expect.poll(() => prompts.length).toBe(3);
  expect(prompts[2]).toEqual(prompts[1]);
  await expect(area.getByText(/Достигнут лимит токенов/)).toBeVisible();
  await area.getByText('Продолжить ответ').click();
  await expect.poll(()=>prompts.length).toBe(4);
  expect(prompts[3].messages.at(-2)?.content).toBe('Ответ тестового сервера');
  expect(prompts[3].messages.at(-1)?.content).toContain('Продолжи');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await area.getByText('Очистить', { exact: true }).click();
  await expect(area.getByText('Ответ тестового сервера')).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  const other='test:12b';
  await page.route('**/api/v1/engines/ollama/models',route=>route.fulfill({json:{catalog:{models:[name,other].map(name=>({name,bytes:500}))}}}));
  await page.route('**/api/v1/lab/compare',route=>{
    expect(route.request().postDataJSON()).toMatchObject({models:[name,other],question:'Вопрос',blind:true});
    return route.fulfill({json:{id:'two'}});
  });
  await page.route('**/api/v1/lab/jobs/two',route=>route.fulfill({json:{}}));
  await page.route('**/api/v1/lab/jobs/two/events',route=>route.fulfill({contentType:'text/event-stream',
    body:'data: '+JSON.stringify({status:'completed',phase:'completed',blind:true,
      answers:[other,name].map(name=>({name,text:'Демо',metrics:{tokens_s:42}}))})+'\n\n'}));
  await area.getByText('Сравнение',{exact:true}).click();
  await area.getByText('Показать модели').click();
  for (const label of [name,other]) await area.getByLabel(label).check();
  await area.getByLabel('Вопрос для всех моделей').fill('Вопрос');
  await area.getByText('Сравнить ответы').click();
  const answers=area.locator('.comparison-grid');
  await expect(answers.getByText('Демо')).toHaveCount(2);
  await expect(answers).not.toContainText(other);
  await expect(answers).not.toContainText('42');
  const star=answers.getByLabel('5 из 5').first();
  await star.click();
  await area.getByText('Раскрыть модели').click();
  await expect(star).toHaveAttribute('aria-pressed','true');
  await expect(answers).toContainText('Ответ A · '+other);
  await answers.getByText('Добавить заметку').first().click();
  await answers.getByRole('textbox').fill('Интересный стиль');
  await answers.getByText('Сохранить заметку').click();
  await expect(answers.getByText('Интересный стиль')).toBeVisible();
  await nav(page, 'Чат');
  await expect(page.getByText('Отдельное сообщение')).toHaveCount(0);
});

test('image lab imports reusable file bindings and shows a local test preview', async ({ page }) => {
  const name = 'example.safetensors';
  let models = {};
  const submissions: { params: { positive: string; seed: number }; allow_ram: boolean }[] = [];
  let faceReady = false, portraitReady = false;
  const common = { width: 832, height: 1216, steps: 26, sampler: 'euler', scheduler: 'simple', seed: 0 };
  const split = { diffusion_model: 'Diffusion_Models', text_encoder: 'Text_Encoders', vae: 'VAE' };
  const bounds = { min: 1, max: 10000, type: 'int', step: 1 };
  const files = { diffusion_model: name, text_encoder: name, vae: name };
  await page.route('**/api/v1/lab', route => route.fulfill({ json: {
    enabled: true, preferences: { keep_alive: 900 }, state: 'idle', queue: [], owned: {}, ram_total: 65536,
    ram_free: 45000, cpu: 7, disk_free: 270000, vram_reserve: 1024, ram_reserve: 8192,
    gpu: { source: 'nvml', total: 12288, free: 10240, name: 'GPU · тест' },
  } }));
  await page.route('**/api/v1/lab/images', route => {
    if (route.request().method() === 'PUT') {
      models = route.request().postDataJSON().models;
      return route.fulfill({ json: { saved: true } });
    }
    if (route.request().method() === 'POST') {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: 'preview' } });
    }
    return route.fulfill({ json: {
      face_files: ['ComfyUI_IPAdapter_plus-' + 'e'.repeat(40) + '.zip', 'ip-adapter-plus_sdxl_vit-h.safetensors',
        'model.safetensors', 'ip-adapter-plus-face_sdxl_vit-h.safetensors'].map((name, i) =>
          ({name, optional:i === 3, ok:i === 3 ? portraitReady : faceReady, url:'https://example.test/fixture'})),
      models, groups: ['Checkpoints', ...Object.values(split)].map(directory =>
        ({ directory, files: [{ name, bytes: 1073741824 }] })),
      profiles: {
        illustrious: { label: 'SDXL', style: 'tags', slots: { checkpoint: 'Checkpoints' }, defaults: { ...common, cfg: 4.5, negative: '' } },
        anima: { label: 'Anima 2B', style: 'tags', slots: split, defaults: { ...common, cfg: 4.5, negative: '' } },
        turbo: { label: 'Krea 2 Turbo', style: 'natural', slots: split, defaults: common },
      },
      constraints: { width: bounds, height: bounds, steps: bounds, cfg: { ...bounds, type: 'float' }, seed: bounds,
        sampler: { type: 'choice', choices: ['euler'] }, scheduler: { type: 'choice', choices: ['simple'] } },
    } });
  });
  await page.route('**/api/v1/lab/jobs/preview/events', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'data: ' + JSON.stringify({ id: 'preview', image: 'preview.png', status: 'completed', phase: 'completed',
      ...(submissions.length === 5 ? {original:'original',detected_crop:{x:140,y:65,side:300}} : {}),
      metrics: { total_ms: 3200, peak_vram: 8000, peak_ram: 24000 } }) + '\n\n',
  }));
  await page.route('**/api/v1/lab/jobs/preview', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/lab/images/original', async route => route.fulfill({
    contentType: 'image/webp', body: await readFile('public/portrait.webp'),
  }));
  await page.route('**/api/v1/lab/images/preview', async route => route.fulfill({
    contentType: 'image/webp', body: await readFile('public/portrait.webp'),
  }));
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  await expect(page.getByRole('heading', { name: 'Алиса', exact: true })).toBeVisible();
  await nav(page, 'Тестирование ИИ');
  const area = page.locator('.lab');
  await area.getByRole('button', { name: 'Изображения', exact: true }).click();
  await expect(area.getByLabel('Checkpoint')).toBeVisible();
  await area.locator('input[type=file][accept=".json,application/json"]').setInputFiles({
    name: 'models.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ models: { example: { profile: 'anima', components: files, defaults: { steps: 24 } } } })),
  });
  await expect(area.getByLabel('Шаги')).toHaveValue('24');
  await area.getByLabel('Размещение весов').selectOption('balanced');
  await area.getByLabel('Профиль графа').selectOption('turbo');
  await expect(area.getByLabel('Размещение весов')).toHaveValue('gpu');
  await expect(area.getByLabel('Негативный промт')).toHaveCount(0);
  await area.getByLabel('Мои модели').selectOption('example');
  await area.getByLabel('Промт · теги').fill('forest, mountains');
  await area.getByLabel('Seed').fill('42');
  await page.screenshot({path: '../docs/screenshots/lab-images.png'});
  await area.getByRole('button', { name: 'Создать изображение' }).click();
  await expect(area.getByAltText('Результат генерации')).toBeVisible();
  expect(submissions[0].params.positive).toBe('forest, mountains');
  expect(submissions[0].params.seed).toBe(42);
  expect(submissions[0].allow_ram).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  const image = area.locator('.image-lab');
  await image.getByLabel('Название модели').fill('Лес');
  await image.getByLabel('Формат промта').selectOption('natural');
  await image.getByLabel('Размещение весов').selectOption('conserve');
  await image.getByText('Сохранить настройки модели').click();
  await expect(image.getByText('Настройки моделей сохранены.')).toBeVisible();
  await image.getByLabel('Мои модели').selectOption('');
  await image.getByLabel('Мои модели').selectOption({ label: 'Лес' });
  await expect(image.getByLabel('Размещение весов')).toHaveValue('conserve');
  await expect(image.getByLabel('Формат промта')).toHaveValue('natural');

  await page.route('**/api/v1/engines/ollama/models', route =>
    route.fulfill({ json: { catalog: { models: [{ name: 'fixture:local' }] } } }));
  const report = { version: '0.1.8', profile: 'anima', parameters: { seed: 42 }, runs: [{
    status: 'completed', kind: 'text', metrics: { total_ms: 500, vram_total: 12288, ram_total: 65536, peak_vram: 9800 },
    trace: [[0, 2050, 13200, 2, 32, 'loading'], [250, 9800, 18000, 90, 43, 'generating'], [500, 9300, 17800, 76, 46, 'generating']],
  }] };
  for (const [kind, result] of Object.entries({ prompt: { draft: { positive: 'A green forest.' } }, benchmark: { report } })) {
    await page.route('**/api/v1/lab/' + kind, route => route.fulfill({ json: { id: kind } }));
    await page.route('**/api/v1/lab/jobs/' + kind + '/events', route => route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: ' + JSON.stringify({ status: 'completed', phase: 'completed', ...result }) + '\n\n',
    }));
    await page.route('**/api/v1/lab/jobs/' + kind, route => route.fulfill({ json: {} }));
  }
  await image.getByLabel('Помощник промтов').check();
  await expect(image.getByLabel('Режим обработки')).toHaveValue('adapt');
  await image.getByLabel('Художественный стиль').selectOption('custom');
  await image.getByLabel('Свой стиль', {exact:true}).fill('Пастель');
  await image.getByLabel(/Внешность персонажа/).fill('Рыжая белка');
  await image.getByLabel('Описание на русском языке').fill('Зелёный лес');
  await image.getByText('Обновить список').click();
  const outgoing = page.waitForRequest('**/api/v1/lab/prompt');
  await image.getByText('Подготовить промт').click();
  expect((await outgoing).postDataJSON()).toMatchObject({ model: 'fixture:local', style: 'natural', mode: 'adapt',
    appearance: 'Рыжая белка', art: 'custom', custom_art: 'Пастель' });
  await expect(image.getByText('A green forest.')).toBeVisible();
  await expect(image.getByText('Выбранный стиль · Пастель')).toBeVisible();
  await expect(image.getByText('Создать изображение')).toBeDisabled();
  await page.screenshot({path: '../docs/screenshots/lab-helper.png'});
  page.once('dialog', dialog => dialog.accept());
  await image.getByText('Перенести в поля промта').click();
  await expect(image.getByLabel('Промт · описание')).toHaveValue('A green forest.');
  expect(submissions).toHaveLength(1);
  await image.getByLabel('Промт · описание').fill('A green forest at dawn.');
  await image.getByText('Создать изображение').click();
  await expect(image.getByAltText('Результат генерации')).toBeVisible();
  expect(submissions[1].params.positive).toBe('A green forest at dawn.');
  expect(submissions[1].allow_ram).toBe(true);
  await image.getByLabel('Профиль графа').selectOption('turbo');
  await expect(image.getByText(/Параметры изменились/)).toBeVisible();
  await image.getByText('Оставить перенесённый текст', {exact:false}).click();
  await image.getByLabel('Профиль графа').selectOption('illustrious');
  await image.getByLabel('Checkpoint').selectOption(name);
  await image.getByLabel('Файл референса').setInputFiles('public/portrait.webp');
  await expect(image.getByAltText('Кадрирование референса')).toBeVisible();
  await image.getByText('Память и совместимость', {exact:false}).click();
  await image.getByLabel('Декодировать VAE по частям').check();
  await image.getByLabel('Влияние референса').fill('60');
  await image.getByLabel('Seed').fill('76');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await image.getByText('Создать изображение').click();
  await expect.poll(() => submissions.length).toBe(3);
  expect(submissions[2]).toMatchObject({tiled_vae:true, reference:{strength:60}, params:{seed:76}});
  await expect(image.getByText(/Референс 60/)).toBeVisible();
  await image.getByRole('button', {name:'Лицо', exact:true}).click();
  await expect(image.getByText(/Нужны компоненты/)).toBeVisible();
  await expect(image.getByText('Создать изображение')).toBeDisabled();
  await image.getByLabel('Размер рамки').fill('240');
  await image.getByLabel('Влияние лица').fill('70');
  const stage = image.getByRole('group',{name:/Область лица/});
  await stage.click({position:{x:12,y:12}});
  await stage.press('Shift+ArrowRight');
  await stage.press('Shift+ArrowDown');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(() => area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({width:1440,height:900});
  faceReady = true;
  await image.getByRole('button',{name:'Проверить файлы',exact:true}).click();
  await expect(image.getByText(/Компоненты найдены/)).toBeVisible();
  await image.getByRole('button', {name:'Весь кадр',exact:true}).click();
  await expect(image.getByLabel('Влияние референса')).toHaveValue('60');
  await image.getByRole('button',{name:'Лицо',exact:true}).click();
  await expect(image.getByLabel('Влияние лица')).toHaveValue('70');
  await image.getByText('Создать изображение').click();
  await expect.poll(() => submissions.length).toBe(4);
  expect(submissions[3]).toMatchObject({reference:{mode:'face', strength:70, crop:{x:1,y:1,side:240}},
    params:{seed:76, positive:'A green forest at dawn.'}});
  await expect(image.getByText(/Лицо · IP-Adapter 70/)).toBeVisible();
  await image.getByLabel('Обработка лица').selectOption('auto');
  await expect(image.getByText('Создать сцену и обработать лицо')).toBeEnabled();
  await image.getByLabel('Адаптер для лица').selectOption('plus_face');
  await expect(image.getByText('Создать сцену и обработать лицо')).toBeDisabled();
  await expect(image.getByText(/Проверьте · Plus Face/)).toBeVisible();
  portraitReady = true;
  await image.getByRole('button',{name:'Проверить файлы',exact:true}).click();
  await expect(image.getByText('Создать сцену и обработать лицо')).toBeEnabled();
  await image.getByRole('textbox', {name:'Промт для лица',exact:true}).fill('Friendly smile');
  await image.getByLabel('Негативный промт', {exact:true}).fill('close up');
  await image.getByLabel('Отдельные исключения для лица').check();
  await image.getByLabel('Негативный промт для лица').fill('blur');
  await image.getByText('Создать сцену и обработать лицо').click();
  await expect(image.getByAltText('Сцена до обработки лица')).toBeVisible();
  await expect(image.getByAltText('Лицо после обработки')).toBeVisible();
  expect(submissions[4]).toMatchObject({reference:{strength:25},params:{positive:'A green forest at dawn.'},
    detail:{adapter:'plus_face',strength:80,denoise:40,resolution:768,prompt:'Friendly smile',negative:'blur'}});

  const prompts: unknown[] = [];
  await page.route('**/api/v1/lab/prompts', route => {
    if (route.request().method() === 'POST') prompts.push({...route.request().postDataJSON(), id:'fixture'});
    return route.fulfill({ json:{prompts} });
  });
  await page.route('**/api/v1/lab/prompts/fixture', route => {
    expect(route.request().method()).toBe('DELETE');
    prompts.pop();
    return route.fulfill({ json:{prompts} });
  });
  await image.getByLabel('Промт · теги').fill('Edited');
  await image.getByRole('textbox', {name:'Промт для лица',exact:true}).fill('Edited face');
  await image.getByLabel('Seed').fill('23');
  await image.getByText('Сохранить промт результата').click();
  const dialog = image.getByRole('dialog');
  await dialog.getByLabel('Название промта').fill('Рассвет');
  await dialog.getByLabel('Сохранить Seed 76').check();
  await dialog.getByText('Сохранить в библиотеку').click();
  await expect(dialog).toHaveCount(0);
  expect(prompts).toMatchObject([{generation:expect.objectContaining({profile:expect.any(String)}),id:'fixture',title:'Рассвет',positive:'A green forest at dawn.',negative:'close up',
    face:{prompt:'Friendly smile',negative:'blur'},seed:76}]);
  await page.setViewportSize({width:390,height:844});
  await image.getByText('Мои промты').click();
  await expect(dialog.getByText('Рассвет')).toBeVisible();
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('searchbox').fill('абв');
  await expect(dialog.getByText('Ничего не найдено.')).toBeVisible();
  await dialog.getByRole('searchbox').fill('SMILE');
  page.once('dialog', d => d.accept());
  await dialog.getByText('Подставить текст').click();
  await expect(image.getByLabel('Seed')).toHaveValue('23');
  await expect(image.getByLabel('Промт · теги')).toHaveValue('A green forest at dawn.');
  await expect(image.getByRole('textbox', {name:'Промт для лица',exact:true})).toHaveValue('Friendly smile');
  await expect(image.getByLabel('Негативный промт для лица')).toHaveValue('blur');
  await image.getByText('Мои промты').click();
  page.once('dialog', d => d.accept());
  await dialog.getByText('С Seed 76').click();
  await expect(image.getByLabel('Seed')).toHaveValue('76');
  await expect(image.getByLabel('Checkpoint')).toHaveValue(name);
  await expect(image.getByText('Создать сцену и обработать лицо')).toBeEnabled();
  expect(submissions).toHaveLength(5);
  await image.getByText('Мои промты').click();
  page.once('dialog', d => d.accept());
  await dialog.getByRole('button', {name:'Удалить Рассвет'}).click();
  await expect(dialog.getByText('Здесь появятся сохранённые промты.')).toBeVisible();
  await dialog.getByLabel('Закрыть').click();
  await page.setViewportSize({width:1440,height:900});
  await image.getByText('Обработать лицо на этом кадре').click();
  await expect(image.getByLabel('Размер овала')).toHaveValue('300');
  await image.getByLabel('Размер овала').fill('240');
  await image.getByLabel('Влияние на лицо').fill('75');
  await image.getByLabel('Размер фрагмента').selectOption('512');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(() => area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({width:1440,height:900});
  await image.getByRole('button',{name:'Обработать лицо',exact:true}).click();
  await expect.poll(() => submissions.length).toBe(6);
  expect(submissions[5]).toMatchObject({params:{seed:76,positive:'Friendly smile'},
    detail:{strength:75,resolution:512,scene:{crop:{x:170,y:95,side:240},data:expect.any(String)}}});
  await image.getByText('Убрать сцену',{exact:true}).click();
  await expect(image.getByRole('button',{name:'Обработать лицо',exact:true})).toBeDisabled();
  await image.getByLabel('Файл готовой сцены').setInputFiles('public/portrait.webp');
  await expect(image.getByRole('button',{name:'Обработать лицо',exact:true})).toBeEnabled();
  // Even a completely silent event stream must not strand the saved scene or the cancel button.
  let cancelled = false;
  await page.route('**/api/v1/lab/images', route => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ json:{id:'silent'} });
  }, {times:1});
  await page.route('**/api/v1/lab/jobs/silent/events', () => {});
  await page.route('**/api/v1/lab/jobs/silent/cancel', route => {
    cancelled = true;
    return route.fulfill({json:{requested:true}});
  });
  await page.route('**/api/v1/lab/jobs/silent', route => route.fulfill({json:{
    id:'silent', status:cancelled ? 'cancelled' : 'running', phase:cancelled ? 'cancelled' : 'detecting',
    metrics:{}, original:'original',
  }}));
  await image.getByLabel('Обработка лица').selectOption('auto');
  await image.getByLabel('Seed').fill('');
  await image.getByText('Создать сцену и обработать лицо').click();
  await expect(image.getByText('Поиск лица на сцене')).toBeVisible({timeout:7000});
  await expect(image.getByText('Seed ' + submissions[6].params.seed + ' · Tests', {exact:false})).toBeVisible();
  await image.getByText('Сохранить промт результата').click();
  await expect(dialog.getByLabel('Сохранить Seed ' + submissions[6].params.seed)).toBeVisible();
  await dialog.getByLabel('Закрыть').click();
  await image.getByText('Остановить генерацию').click();
  await expect(image.getByText('Останавливаем генерацию…')).toBeDisabled();
  await expect(image.getByText('Тест остановлен')).toBeVisible({timeout:7000});
  await expect(image.getByAltText('Сцена до обработки лица')).toBeVisible();
  await expect(image.getByText('Создать сцену и обработать лицо')).toBeEnabled();
  expect(submissions).toHaveLength(7);
  await image.getByLabel('Обработка лица').selectOption('single');
  await expect(image.getByLabel('Влияние лица')).toHaveValue('70');
  await image.getByRole('button',{name:'Убрать',exact:true}).click();
  await expect(image.getByAltText('Кадрирование референса')).toHaveCount(0);
  await image.getByText('Взять последний результат').click();
  await expect(image.getByAltText('Кадрирование референса')).toBeVisible();
  await image.getByLabel('Файл референса').setInputFiles({
    name: 'broken.png', mimeType:'image/png', buffer: Buffer.from('not a PNG'),
  });
  await expect(image.getByText(/Оставлен предыдущий референс/)).toBeVisible();
  await image.getByLabel('Профиль графа').selectOption('anima');
  await expect(image.getByAltText('Кадрирование референса')).toHaveCount(0);
  await image.getByText('Сохранить промт', {exact:true}).click();
  await dialog.getByLabel('Название промта').fill('Лес');
  await dialog.getByLabel('Название промта').press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(prompts).toMatchObject([{generation:expect.objectContaining({profile:expect.any(String)}),id:'fixture',title:'Лес',positive:'A green forest at dawn.',negative:'close up'}]);
  expect(submissions).toHaveLength(7);
  await area.getByRole('button', { name: 'Производительность' }).click();
  const perf = area.locator('.lab-performance');
  await perf.getByRole('button',{name:'Обновить список'}).click();
  await perf.getByText('Запустить тестирование').click();
  await expect(perf.getByLabel('Видеопамять')).toBeVisible();
  await page.screenshot({path: '../docs/screenshots/lab-performance.png'});
  const download = page.waitForEvent('download');
  await perf.getByText('Сохранить отчёт').click();
  expect(JSON.parse(await readFile(await (await download).path(), 'utf8'))).toEqual(report);
  await page.setViewportSize({width:3840,height:2160});
  await expect(area).toHaveCSS('background-image','none');
  const panel = perf.locator('.memory-check');
  await expect(panel.getByRole('button',{name:/Проверить память/})).toBeDisabled();
  await panel.getByLabel('fixture:local').check();
  await panel.getByLabel(/Лес ·/).check();
  const memory = {profile:'memory',version:'0.1.25',parameters:{num_ctx:4096},runs:[
    {...report.runs[0],metrics:{before_free:9920,after_free:9900,min_free:1820,profile_mib:8794,gpu_mib:8000,ram_mib:0}},
    {kind:'image',status:'failed',reason:'preflight',memory_mode:'conserve',metrics:{shortage_mib:55,target_mib:2560}},
  ]};
  await page.route('**/api/v1/lab/jobs/benchmark/events', route=>route.fulfill({
    contentType:'text/event-stream',body:'data: '+JSON.stringify({status:'completed',phase:'completed',report:memory})+'\n\n',
  }));
  const probe = page.waitForRequest('**/api/v1/lab/benchmark');
  await panel.getByText('Проверить память · 2').click();
  expect((await probe).postDataJSON()).toMatchObject({calibrate:true,allow_ram:true,models:['fixture:local'],
    bindings:[{memory_mode:'conserve',display_name:'Лес'}]});
  await expect(panel.getByText(/Оценка сохранена · с резервом потребуется 9818/)).toBeVisible();
  await expect(panel.getByText(/Для запуска не хватило 55/)).toBeVisible();
  await expect(panel.getByLabel('Видеопамять')).toHaveCount(0);
  await panel.getByText('Графики и этапы').click();
  await expect(panel.getByLabel('Видеопамять')).toBeVisible();
  await panel.getByText('Графики и этапы').click();
  await expect(panel.getByLabel('Видеопамять')).toHaveCount(0);
  await page.setViewportSize({width:1440,height:1100});
  await panel.screenshot({path:'../docs/screenshots/memory-test.png'});
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('image model wizard checks missing files and preserves the scene and existing model', async ({page}) => {
  const name = 'new.safetensors';
  const defaults = {width:832, height:1216, steps:26, seed:0, negative:'', cfg:4.5, sampler:'euler', scheduler:'simple'};
  const slots = {diffusion_model:'Diffusion_Models', text_encoder:'Text_Encoders', vae:'VAE'};
  const existing = {profile:'illustrious', components:{checkpoint:'old.safetensors'}, defaults:{steps:24}};
  let models = {existing}, available = false, runs = 0;
  const notes: Record<string,string> = {};
  await page.route('**/api/v1/lab/models/notes', route => {
    const {key,text} = route.request().postDataJSON();
    if (text) notes[key] = text;
    else delete notes[key];
    return route.fulfill({json:notes});
  });
  await page.route('**/api/v1/lab', route => route.fulfill({ json: {
    enabled:true, preferences:{keep_alive:900}, state:'idle', queue:[], owned:{}, ram_total:65536,
    ram_free:45000, cpu:7, disk_free:270000, vram_reserve:1024, ram_reserve:8192,
    gpu:{source:'nvml', total:12288, free:10240, name:'GPU · тест'},
  } }));
  await page.route('**/api/v1/lab/images', route => {
    if (route.request().method() === 'PUT') models = route.request().postDataJSON().models;
    if (route.request().method() === 'POST') runs++;
    const bounds = { min:1, max:10000, type:'int', step:1 };
    return route.fulfill({json:{
      models, notes, groups:['Checkpoints', ...Object.values(slots)].map(directory => ({directory,
        files:directory === 'VAE' && !available ? [] : [{name:directory === 'Checkpoints' ? 'old.safetensors' : name, bytes:1024}]})),
      profiles:{
        illustrious:{label:'SDXL', style:'tags', slots:{checkpoint:'Checkpoints'}, defaults},
        anima:{label:'Anima 2B', style:'tags', slots, defaults},
      },
      constraints:{ width:bounds, height:bounds, steps:bounds, seed:bounds, cfg:{...bounds,type:'float'},
        sampler:{type:'choice',choices:['euler']}, scheduler:{type:'choice',choices:['simple']} },
    }});
  });
  await page.route('**/api/v1/lab/models/inspect', route => {
    expect(route.request().postDataJSON()).toEqual({directory:'Diffusion_Models', name});
    return route.fulfill({json:{
      family:'anima', profile:'anima', choices:['anima'], bytes:4300000000, types:['BF16'], embedded:[],
      ready:available, confirm:false, parts:[
        {slot:'text_encoder', directory:'Text_Encoders', status:'match', selected:name},
        {slot:'vae', directory:'VAE', status:available ? 'match' : 'missing', selected:available ? name : '',
          expected:'qwen_image_vae.safetensors', bytes:253806246, url:'https://example.test/vae'},
      ], capacity:available ? {gpu:7350, offload:6500, free:10240, ram:17350, ram_free:45000, advice:'Можно начать с режима «Только GPU».'} : undefined,
    }});
  });
  await reset(page);
  await page.getByRole('button', {name:'Открыть демо'}).click();
  await expect(page.getByRole('heading', {name:'Алиса', exact:true})).toBeVisible();
  await nav(page, 'Тестирование ИИ');
  const area = page.locator('.lab');
  await area.getByRole('button', {name:'Изображения', exact:true}).click();
  await area.getByLabel('Промт · теги').fill('red cabin');
  const memo = 'Мягкий свет, плохо рисует вывески';
  await area.getByRole('button',{name:'Добавить заметку'}).click();
  const editor = page.getByRole('dialog',{name:'Моя заметка'});
  await editor.getByRole('textbox').fill(memo);
  await editor.getByRole('button',{name:'Сохранить заметку'}).click();
  await expect(area.getByText(memo, {exact:true})).toBeVisible();
  expect(notes['Checkpoints/old.safetensors']).toBe(memo);
  await area.getByRole('button', {name:'Добавить модель'}).click();
  const wizard = page.getByRole('dialog', {name:'Добавить модель'});
  await wizard.getByLabel('Основной файл').selectOption({label:name});
  await expect(wizard.getByText('Файл не найден')).toBeVisible();
  await expect(wizard.getByText(/Models\/VAE/)).toContainText('qwen_image_vae');
  const apply = wizard.getByRole('button', {name:'Подставить настройки'});
  await expect(apply).toBeDisabled();
  await page.setViewportSize({width:390,height:800});
  expect(await wizard.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  available = true;
  await wizard.getByRole('button', {name:'Проверить повторно'}).click();
  await expect(apply).toBeEnabled();
  await expect(wizard.getByLabel('Экономия VRAM')).not.toBeChecked();
  await apply.click();
  await page.setViewportSize({width:1440,height:900});
  await expect(area.getByLabel('Мои модели')).toHaveValue('');
  await expect(area.getByLabel('Промт · теги')).toHaveValue('red cabin');
  await expect(area.getByLabel('Размещение весов')).toHaveValue('gpu');
  await expect(area.getByLabel('Профиль графа')).toHaveCount(0);
  await area.getByLabel('Расширенные настройки').check();
  await expect(area.getByLabel('Профиль графа')).toHaveValue('anima');
  await expect(area.getByRole('combobox',{name:'VAE',exact:true})).toHaveValue(name);
  expect(models).toEqual({existing});
  await area.getByRole('button',{name:'Сохранить настройки модели'}).click();
  await expect(area.getByText('Настройки моделей сохранены.')).toBeVisible();
  expect(models.existing).toEqual(existing);
  expect(Object.values(models)).toHaveLength(2);
  expect(JSON.stringify(models)).not.toContain(memo);
  await expect(area.getByText(memo, {exact:true})).toHaveCount(0);
  await area.getByLabel('Мои модели').selectOption('existing');
  await expect(area.getByText(memo, {exact:true})).toBeVisible();
  await area.getByRole('button',{name:'Моя заметка · изменить'}).click();
  await expect(editor.getByRole('textbox')).toHaveValue(memo);
  await editor.getByRole('textbox').fill('Новая заметка');
  await editor.getByRole('button',{name:'Сохранить заметку'}).click();
  await expect(area.getByText('Новая заметка', {exact:true})).toBeVisible();
  await area.getByRole('button',{name:'Моя заметка · изменить'}).click();
  page.once('dialog', dialog => dialog.accept());
  await editor.getByRole('button',{name:'Удалить заметку'}).click();
  await expect(area.getByRole('button',{name:'Добавить заметку'})).toBeVisible();
  expect(notes).toEqual({});
  expect(runs).toBe(0);
});

test('appearance library edits a local vision draft and reuses a different persona without switching chat', async ({page}) => {
  const vision = 'fixture:vision';
  const output = 'Серые глаза, пушистые рыжие волосы.';
  const edited = 'Серые глаза, рыжие волосы.';
  const input = {name:'fictional.webp', mimeType:'image/webp', buffer:await readFile('public/portrait.webp')};
  let requests = 0;
  await page.route('**/api/v1/lab', route => route.fulfill({ json:{
    enabled:true, preferences:{keep_alive:900, selection:vision}, state:'idle', queue:[], owned:{}, ram_total:65536,
    ram_free:45000, cpu:7, disk_free:270000, vram_reserve:1024, ram_reserve:8192,
    gpu:{source:'nvml', total:12288, free:10240, name:'GPU · тест'},
  }}));
  await page.route('**/api/v1/lab/appearance', route => {
    requests++;
    const req = route.request().postDataJSON();
    expect(req.model).toBe(vision);
    expect(req.consent).toBe(true);
    expect(req.crop.side).toBeGreaterThan(32);
    expect(req.data).toBe(input.buffer.toString('base64'));
    return route.fulfill({json:{id:'face'}});
  });
  await page.route('**/api/v1/lab/jobs/face/events', route => route.fulfill({
    contentType:'text/event-stream',
    body:'data: ' + JSON.stringify({status:'completed', phase:'completed', appearance:output}) + '\n\n',
  }));
  await page.route('**/api/v1/lab/jobs/face', route => route.fulfill({json:{}}));
  await page.route('**/api/v1/lab/images', route => route.fulfill({json:{
    models:{}, groups:[], constraints:{seed:{type:'int',min:0,max:10000,step:1}},
    profiles:{anima:{label:'Anima',style:'tags',slots:{diffusion_model:'Diffusion_Models'},defaults:{seed:0}}},
  }}));
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  await nav(page, 'Профиль');
  const profile = page.getByLabel('Активный персонаж');
  const original = await profile.inputValue();
  await page.getByLabel('Разделы профиля').getByRole('button',{name:'Внешность'}).click();
  const field = page.getByLabel('Appearance Prompt');
  const before = await field.inputValue();
  await page.getByRole('button',{name:'Описать по фото'}).click();
  const photo = page.getByRole('dialog',{name:'Описать по фото'});
  const file = photo.getByLabel('Фото для описания');
  await expect(file).toBeDisabled();
  await photo.getByRole('checkbox').check();
  await file.setInputFiles(input);
  await photo.getByRole('group',{name:/Область лица/}).press('ArrowRight');
  await page.screenshot({path:'../docs/screenshots/vision-crop.png',animations:'disabled'});
  await photo.getByRole('button',{name:'Получить описание'}).click();
  await expect(photo.getByRole('textbox')).toHaveValue(output);
  await expect(field).toHaveValue(before);
  await photo.getByRole('textbox').fill(edited);
  page.once('dialog', dialog => dialog.accept());
  await photo.getByRole('button',{name:'Перенести в анкету'}).click();
  await expect(field).toHaveValue(edited);
  const save = page.getByRole('button',{name:'Сохранить персонажа'});
  await expect(save).toBeDisabled();
  await page.getByLabel('Подтверждаю изменения ключевых полей профиля').check();
  await save.click();
  await expect(page.getByText('Профиль сохранён.')).toBeVisible();
  await page.getByRole('button',{name:'Дублировать'}).click();
  await expect(profile.locator('option:checked')).toHaveText('Алиса (копия)');
  const copy = await profile.inputValue();
  await page.getByLabel('Разделы профиля').getByRole('button',{name:'Внешность'}).click();
  const long = 'Тёмные волосы. '.repeat(60);
  await field.fill(long);
  await page.getByLabel('Подтверждаю изменения ключевых полей профиля').check();
  await save.click();
  await expect(page.getByText('Профиль сохранён.')).toBeVisible();
  await nav(page,'Тестирование ИИ');
  const area = page.locator('.lab');
  await area.getByRole('button',{name:'Изображения',exact:true}).click();
  await area.getByLabel('Помощник промтов').check();
  const open = area.getByRole('button',{name:'Библиотека внешности'});
  await open.click();
  const library = page.getByRole('dialog',{name:'Библиотека внешности'});
  const pick = library.getByLabel('Персонаж для сцены');
  await pick.selectOption(copy);
  await expect(library.getByLabel('Текст для этой сцены')).toHaveValue(long);
  const apply = library.getByRole('button',{name:'Подставить внешность'});
  await expect(apply).toBeDisabled();
  await pick.selectOption(original);
  await expect(library.getByLabel('Текст для этой сцены')).toHaveValue(edited);
  await page.setViewportSize({width:390,height:800});
  expect(await library.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({path:'../docs/screenshots/appearance-picker.png',animations:'disabled'});
  await library.getByLabel('Текст для этой сцены').fill('Серые глаза, коса.');
  await apply.click();
  await page.setViewportSize({width:1440,height:900});
  await expect(area.getByLabel(/Внешность персонажа/)).toHaveValue('Серые глаза, коса.');
  await open.click();
  await pick.selectOption(original);
  await expect(library.getByLabel('Текст для этой сцены')).toHaveValue(edited);
  await library.getByRole('button',{name:'Закрыть'}).click();
  await nav(page,'Профиль');
  await expect(profile).toHaveValue(copy);
  expect(requests).toBe(1);
});

test('scene dialogue accepts edited proposals, discards rejected context and restores SDXL drafts', async ({page}) => {
  const name = 'demo.safetensors';
  const model = 'hf.co/Example/Long-Model-Name-9B-NEO-IMATRIX-MAX-MTP-i1-GGUF:Q6_K';
  const other = 'hf.co/Example/Model-X-12B-v1-GGUF:Q4_K_M';
  let models = [{name:model,bytes:7558902869}, {name:other,bytes:7477000000}];
  const profile = { label: 'SDXL', style: 'tags', slots:{checkpoint:'Checkpoints'},
    defaults:{seed:0,negative:''} };
  await page.route('**/api/v1/lab', route => route.fulfill({ json:{
    enabled:true, preferences:{keep_alive:900, selection:model}, state:'idle', queue:[], owned:{}, ram_total:65536,
    ram_free:45000, cpu:7, disk_free:270000, vram_reserve:1024, ram_reserve:8192,
    gpu:{source:'nvml', total:12288, free:10240, name:'GPU · тест'},
  }}));
  let generations = 0;
  await page.route('**/api/v1/lab/images', route => {
    if (route.request().method() === 'POST') generations++;
    return route.fulfill({json:{models:{fox:{profile:'illustrious', components:{checkpoint:name},defaults:{}}},
      profiles:{illustrious:profile},groups:[{directory:'Checkpoints', files:[{name,bytes:1024}]}],
      constraints:{seed:{type:'int',min:0,max:10000,step:1}}}});
  });
  await page.route('**/api/v1/engines/ollama/models', route =>
    route.fulfill({json:{catalog:{models}}}));
  const records: Record<string,unknown>[]=[];
  const bookmarks: Record<string,unknown>[]=[];
  let enabled=true;
  await page.route('**/api/v1/lab/prompt-history',route=>{
    const req=route.request();
    if(req.method()==='POST') records.unshift({...req.postDataJSON(),id:String(records.length),created:new Date().toISOString()});
    if(req.method()==='PUT') enabled=req.postDataJSON().enabled;
    if(req.method()==='DELETE') records.length=0;
    return route.fulfill({json:{enabled,prompts:records}});
  });
  await page.route('**/api/v1/lab/prompts',route=>{
    if(route.request().method()==='POST') bookmarks.push({...route.request().postDataJSON(),id:'one'});
    return route.fulfill({json:{prompts:bookmarks}});
  });
  const scene = 'Лисица идёт по набережной Парижа в полный рост. Обязательно голубое платье.';
  const first = scene + ' Вечер, отражения фонарей на мокрой мостовой.';
  const second = scene + ' Фонари, сухая мостовая.';
  const edited = second + ' Лёгкий ветер.';
  const positive = 'red fox, full body, (blue dress:1.25), lanterns';
  const responses = [
    {proposal:{reply:'Предлагаю зажечь фонари и добавить отражения после дождя.',scene:first}},
    {proposal:{reply:'Сохранила фонари и убрала дождь.',scene:second}},
    {draft:{positive,negative:'blurry'}},
    {proposal:{reply:'Можно добавить автомобиль.',scene:edited + ' Рядом автомобиль.'}},
    {proposal:{reply:'Сменим свет.',scene:edited + ' Рассвет.'}},
    {draft:{positive:positive + ', sunrise',negative:'blurry'}},
    {status:'cancelled'},
    {proposal:{reply:'Добавим свет.',scene:first}},
    {proposal:{reply:'Золотые отблески.',scene:second}},
    {status:'failed',phase:'failed',reason:'preflight',comfy_stopped:true,max_model_mib:7464,error:'Не хватает 434 МиБ.'},
    {proposal:{reply:'Свет смягчён.',scene:second},metrics:{gpu_mib:6200,ram_mib:1800,tokens_s:12}},
  ];
  type Body = {scene:string; discussion?:{message:string; previous:unknown[]}};
  const calls: Body[] = [];
  await page.route('**/api/v1/lab/prompt',route=>{
    calls.push(route.request().postDataJSON());
    return route.fulfill({json:{id:'scene'+calls.length}});
  });
  await page.route('**/api/v1/lab/jobs/scene*',route=>route.fulfill({json:{}}));
  await page.route('**/api/v1/lab/jobs/scene*/events',route=>route.fulfill({contentType:'text/event-stream',
    body:'data: '+JSON.stringify({status:'completed',phase:'completed', ...responses[calls.length-1]})+'\n\n'}));
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading', {name:'Алиса',exact:true})).toBeVisible();
  await nav(page,'Тестирование ИИ');
  const area=page.locator('.lab');
  const button=(name:string)=>area.getByRole('button',{name,exact:true});
  await button('Изображения').click();
  await area.getByLabel('Помощник промтов').check();
  await button('Обсудить сцену').click();
  await area.getByLabel('Художественный стиль').selectOption('semi');
  await area.getByLabel(/Внешность персонажа/).fill('Белая грудка, зелёные глаза');
  const description=area.getByLabel('Описание на русском языке');
  const proposal=area.getByLabel('Предложение помощника');
  const question=area.getByLabel('Вопрос или уточнение');
  await description.fill(scene);
  await button('Обновить список').click();
  const picker = area.getByLabel('Локальная модель Ollama');
  await expect(picker).toHaveValue(model);
  await picker.selectOption(other);
  models = [{name:model,bytes:7558902869}];
  await button('Обновить список').click();
  await expect(picker).toHaveValue('');
  await expect(area.getByText(/Прежней модели больше нет/)).toBeVisible();
  await expect(button('Предложить улучшения')).toBeDisabled();
  models = [...models, {name:other,bytes:0}];
  await button('Обновить список').click();
  await expect(picker.locator('option').filter({hasText:other})).toHaveJSProperty('disabled', true);
  await picker.selectOption(model);
  await button('Предложить улучшения').click();
  await expect(proposal).toHaveValue(first);
  await expect(button('Продолжить ответ')).toBeEnabled();
  expect(calls[0]).toMatchObject({model});
  await expect(description).toHaveValue(scene);
  await expect(button('Подготовить промт')).toBeDisabled();
  await question.fill('Оставь фонари, но без дождя.');
  await question.press('Control+Enter');
  await expect(proposal).toHaveValue(second);
  expect(calls[1].scene).toBe(first);
  expect(calls[1].discussion?.previous).toHaveLength(1);
  await proposal.fill(edited);
  await page.setViewportSize({width:390,height:844});
  const panel=area.getByRole('region',{name:'Обсуждение сцены'});
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.setViewportSize({width:1440,height:900});
  await proposal.blur();
  await panel.screenshot({path:'../docs/screenshots/scene-discussion.png',animations:'disabled'});
  await button('Принять описание').click();
  await expect(description).toHaveValue(edited);
  await area.getByLabel('Усилить важные детали').check();
  await area.getByLabel('Подготовить негативный промт').check();
  await button('Подготовить промт').click();
  await expect(area.getByText(positive,{exact:true})).toBeVisible();
  expect(calls[2]).toMatchObject({model,scene:edited,appearance:'Белая грудка, зелёные глаза',negative:true,art:'semi',weights:true});
  expect(calls[2]).not.toHaveProperty('discussion');
  await expect(area.getByLabel('Промт · теги')).toHaveValue('');
  await expect(button('Создать изображение')).toBeDisabled();
  await question.fill('Добавь машину');
  await button('Отправить').click();
  await button('Отклонить').click();
  expect(calls[3].discussion?.previous).toHaveLength(2);
  await question.fill('Теперь только свет на рассвете');
  await button('Отправить').click();
  await button('Принять описание').click();
  expect(calls[4].discussion?.previous).toEqual([]);
  expect(calls[4].scene).toBe(edited);
  await button('Подготовить заново').click();
  await area.getByLabel('Художественный стиль').selectOption('anime');
  await area.getByLabel('Вариант промта').selectOption('1');
  page.once('dialog',dialog=>dialog.accept());
  await button('Вернуть вариант').click();
  await expect(area.getByLabel('Художественный стиль')).toHaveValue('semi');
  await expect(description).toHaveValue(edited);
  await button('Изменить промт').click();
  const editor = area.getByRole('dialog',{name:'Правка промта'});
  const adjusted = positive.replace('1.25','1.15');
  await editor.getByRole('textbox',{name:'Текст промта'}).fill(adjusted);
  await editor.screenshot({path:'../docs/screenshots/scene-editor.png',animations:'disabled'});
  await button('Добавить вариант').click();
  await expect(area.getByLabel('Вариант промта').locator('option')).toHaveCount(3);
  await expect(area.getByLabel('Промт · теги')).toHaveValue('');
  await button('Перенести в поля промта').click();
  await expect(area.getByLabel('Промт · теги')).toHaveValue(adjusted);
  await expect(area.getByRole('textbox',{name:'Негативный промт',exact:true})).toHaveValue('blurry');
  await question.fill('Смени цвет');
  await button('Отправить').click();
  await expect(area.getByText(/Подготовка остановлена/)).toBeVisible();
  await expect(question).toHaveValue('Смени цвет');
  await expect(description).toHaveValue(edited);
  await area.getByLabel('Режим обработки').selectOption('translate');
  await expect(area.getByLabel('Усилить важные детали')).toHaveCount(0);
  page.once('dialog',dialog=>dialog.accept());
  await button('Очистить историю').click();
  await expect(area.getByLabel('Вариант промта')).toHaveCount(0);
  await expect(question).toHaveValue('');
  await expect(area.getByLabel('Промт · теги')).toHaveValue(adjusted);
  expect(records).toContainEqual(expect.objectContaining({scene:edited,original:scene,positive:adjusted,negative:'blurry'}));
  expect(JSON.stringify(records)).not.toContain('Добавь машину');
  await button('Сохранить описание').click();
  await area.getByLabel('Название промта').fill('Идея');
  await button('Сохранить в библиотеку').click();
  await expect(area.getByRole('dialog')).toHaveCount(0);
  expect(bookmarks[0]).toMatchObject({scene:edited,original:scene,positive:''});
  await button('Мои промты').click();
  await button('История описаний').click();
  const toggleHistory=area.getByLabel('Сохранять историю на этом компьютере');
  await toggleHistory.click();
  await expect(toggleHistory).not.toBeChecked();
  await expect.poll(()=>enabled).toBe(false);
  page.once('dialog',d=>d.accept());
  await button('Очистить историю на диске').click();
  await expect.poll(()=>records.length).toBe(0);
  await button('Избранное').click();
  await area.getByRole('searchbox').fill('набережной');
  page.once('dialog',d=>d.accept());
  await button('Открыть исходную идею').click();
  await expect(description).toHaveValue(scene);
  await expect(question).toHaveValue('');
  await button('Предложить улучшения').click();
  await expect(proposal).toHaveValue(first);
  await button('Продолжить ответ').click();
  await expect(panel.getByText('Золотые отблески.')).toBeVisible();
  expect(calls.at(-1)?.discussion?.previous).toHaveLength(1);
  await expect(proposal).toHaveValue(first);
  expect(records).toHaveLength(0);
  expect(generations).toBe(0);
  await question.fill('Сделай свет мягче');
  await button('Отправить').click();
  await expect(area.getByText(/Уточнение сохранено в поле/)).toBeVisible();
  await expect(area.getByText(/можно разрешить частичную загрузку в RAM/)).toBeVisible();
  await expect(picker.locator('option:checked')).toContainText('по оценке помещается');
  await expect(question).toHaveValue('Сделай свет мягче');
  await question.press('Control+Enter');
  await expect(panel.getByText('Свет смягчён.')).toBeVisible();
  await expect(area.getByText(/GPU 6200 МиБ · RAM ≈ 1800 МиБ · 12 ток/)).toBeVisible();
  await expect(question).toHaveValue('');
  await expect(area.getByText(/Уточнение сохранено в поле/)).toHaveCount(0);
});

test('co-creation from a first message, optional card, cast, undo, private project and final prompt', async ({page})=>{
  const model='demo:7b';
  const file='demo.safetensors';
  await page.route('**/api/v1/lab',route=>route.fulfill({json:{
    enabled:true,preferences:{keep_alive:900,selection:model},state:'idle',queue:[],owned:{},ram_total:65536,
    ram_free:45000,cpu:7,disk_free:270000,vram_reserve:1024,ram_reserve:8192,
    gpu:{source:'nvml',total:12288,free:10240,name:'GPU · тест'},
  }}));
  let generations=0;
  await page.route('**/api/v1/lab/images',route=>{
    if(route.request().method()==='POST') generations++;
    return route.fulfill({json:{models:{demo:{profile:'illustrious',components:{checkpoint:file},defaults:{}}},
      profiles:{illustrious:{label:'SDXL',style:'tags',slots:{checkpoint:'Checkpoints'},defaults:{seed:0,negative:''}}},
      groups:[{directory:'Checkpoints',files:[{name:file,bytes:1024}]}],constraints:{seed:{type:'int',min:0,max:10000,step:1}}}});
  });
  await page.route('**/api/v1/lab/prompt-history',route=>route.fulfill({json:{enabled:false,prompts:[]}}));
  await page.route('**/api/v1/engines/ollama/models',route=>route.fulfill({json:{catalog:{models:[{name:model,bytes:4096}]}}}));
  const cast=[{id:'a',name:'Первая анкета',appearance:'Серые глаза'},{id:'b',name:'Вторая анкета',appearance:'Рыжие волосы'}];
  await page.route('**/api/v1/lab/appearances',route=>route.fulfill({json:{items:cast}}));
  const idea='Хочу пару на прогулке по Парижу';
  const proposal='Пара на набережной Сены в сумерках.';
  const requests: Record<string,unknown>[]=[];
  const outputs=[
    {proposal:{reply:'Сумерки или рассвет?',scene:idea}},
    {draft:{positive:'couple walking in Paris'}},
    {proposal:{reply:'Выбрали сумерки.',scene:proposal,changes:{lighting:'Последние лучи солнца'}}},
    {draft:{positive:'couple walking in Paris at dusk'}},
    {proposal:{reply:'Снимем сбоку.',scene:proposal+' Вид сбоку.',changes:{framing:'Сбоку'}}},
  ];
  await page.route('**/api/v1/lab/prompt',route=>{
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{id:'idea'+requests.length}});
  });
  await page.route('**/api/v1/lab/jobs/idea*',route=>route.fulfill({json:{}}));
  await page.route('**/api/v1/lab/jobs/idea*/events',route=>route.fulfill({contentType:'text/event-stream',
    body:'data: '+JSON.stringify({status:'completed',phase:'completed',...outputs[requests.length-1]})+'\n\n'}));
  let projects:Record<string,unknown>[]=[];
  await page.route(/\/api\/v1\/lab\/scene-projects(\/one)?$/,route=>{
    if(route.request().method()==='POST') projects=[{...route.request().postDataJSON(),id:'one',updated:new Date().toISOString()}];
    if(route.request().method()==='DELETE') projects=[];
    return route.fulfill({json:{projects}});
  });
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  await nav(page,'Тестирование ИИ');
  const area=page.locator('.lab');
  const btn=(name:string)=>area.getByRole('button',{name,exact:true});
  await btn('Изображения').click();
  await area.getByLabel('Помощник промтов').check();
  await btn('Создать вместе').click();
  const card=area.getByLabel('Использовать карточку сцены');
  await expect(card).not.toBeChecked();
  const description=area.getByLabel('Описание на русском языке');
  const question=area.getByLabel('Вопрос или уточнение');
  await btn('Обновить список').click();
  await question.fill(idea);
  await btn('Отправить').click();
  await expect(description).toHaveValue(idea);
  await expect(area.getByText('Сумерки или рассвет?')).toBeVisible();
  await page.setViewportSize({width:1440,height:1800});
  await area.locator('.lab-helper').screenshot({path:'../docs/screenshots/co-creation.png',animations:'disabled'});
  await page.setViewportSize({width:1440,height:900});
  expect(requests[0]).toMatchObject({scene:idea,plan:{card:false,details:{},initiative:'partner'}});
  await btn('Подготовить промт').click();
  await expect(area.getByText('couple walking in Paris',{exact:true})).toBeVisible();
  await card.check();
  const place=area.getByLabel('Место',{exact:true});
  await place.fill('Париж');
  await btn('Закрепить · Место').click();
  await expect(place).toBeDisabled();
  await area.getByLabel('Инициатива помощника').selectOption('free');
  for (const person of cast) {
    await btn('Добавить персонажа из библиотеки').click();
    await area.getByLabel('Персонаж для сцены').selectOption(person.id);
    await btn('Подставить внешность').click();
  }
  await area.getByLabel('Роль или положение в кадре').first().fill('Слева');
  await area.getByLabel(/При обрыве по лимиту/).check();
  await question.fill('Хочу сумерки');
  await btn('Отправить').click();
  await expect(area.getByLabel('Предложение помощника')).toHaveValue(proposal);
  expect(requests[2]).toMatchObject({auto_continue:true,plan:{initiative:'free',locked:['place'],details:{place:'Париж'},
    cast:[{role:'Слева',appearance:'Серые глаза'},{role:'',appearance:'Рыжие волосы'}]}});
  expect(JSON.stringify(requests[2])).not.toContain('анкета');
  await expect(btn('Подготовить заново')).toBeDisabled();
  await btn('Принять описание').click();
  const light=area.getByLabel('Свет',{exact:true});
  await expect(light).toHaveValue('Последние лучи солнца');
  await btn('Вернуться на шаг').click();
  await expect(description).toHaveValue(idea);
  await expect(light).toHaveValue('');
  await btn('Принять описание').click();
  await area.getByText('Проекты сцен',{exact:true}).click();
  await area.getByLabel('Название проекта').fill('Набережная');
  await btn('Сохранить проект').click();
  await expect(btn('Открыть проект')).toBeVisible();
  expect(projects[0]).toMatchObject({scene:proposal,original:idea,history:[],message:'',include_dialogue:false});
  await area.getByLabel(/Сохранить переписку и черновик/).check();
  page.once('dialog',d=>d.accept());
  await btn('Обновить проект').click();
  await expect.poll(()=>projects[0]?.history).toHaveLength(2);
  page.once('dialog',d=>d.accept());
  await btn('Новая сцена').click();
  await expect(description).toHaveValue('');
  await area.getByText('Проекты сцен',{exact:true}).click();
  page.once('dialog',d=>d.accept());
  await btn('Открыть проект').click();
  await expect(description).toHaveValue(proposal);
  await expect(place).toBeDisabled();
  await expect(area.getByText('Выбрали сумерки.')).toBeVisible();
  await btn('Подготовить промт').click();
  await expect(btn('Перенести в поля промта')).toBeVisible();
  expect(requests[3]).toMatchObject({scene:proposal,plan:{details:{place:'Париж',lighting:'Последние лучи солнца'}}});
  expect(requests[3]).not.toHaveProperty('discussion');
  await btn('Перенести в поля промта').click();
  await expect(area.getByLabel('Промт · теги')).toHaveValue('couple walking in Paris at dusk');
  await btn('Предложить ракурс').click();
  await expect(area.getByText('Снимем сбоку.')).toBeVisible();
  expect(requests[4]).toMatchObject({discussion:{message:'Предложить ракурс',previous:expect.any(Array)}});
  await btn('Отклонить').click();
  await expect(area.getByLabel('Ракурс и композиция',{exact:true})).toHaveValue('');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>area.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  page.once('dialog',d=>d.accept());
  await btn('Удалить проект Набережная').click();
  await expect(btn('Открыть проект')).toHaveCount(0);
  expect(generations).toBe(0);
});

test('studio uses local models without an active chat and preserves the exact request for replay', async ({page}) => {
  const file = 'studio.safetensors';
  const model = 'demo:7b';
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  let saved = false;
  let cancelled = false;
  const posts: {params: {seed:number; positive:string}; allow_ram:boolean}[] = [];
  const number = {type:'int',min:0,max:9007199254740991,step:1};
  await page.route('**/api/v1/lab', route => route.fulfill({ json: {
    enabled:true, preferences:{selection:model}, state:'idle', owned:{}, gpu:{source:'nvml',total:12288,free:10800},
    queue:posts.length===3 && !cancelled ? [{id:'first',phase:'running'},{id:'s3',phase:'queued'}] : [],
  }}));
  await page.route('**/api/v1/lab/images', route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({json:{
      models:saved ? {studio:{profile:'illustrious',components:{checkpoint:file},defaults:{steps:22},display_name:'Акварель'}} : {},
      profiles:{illustrious:{label:'SDXL',style:'tags',slots:{checkpoint:'Checkpoints'},
        defaults:{width:832,height:1216,steps:26,seed:0,negative:'',cfg:4.5}}},
      groups:[{directory:'Checkpoints',files:[{name:file,bytes:1024}]}],
      constraints:{width:number,height:number,steps:number,seed:number,cfg:{...number,type:'float'}},
    }});
  });
  await page.route('**/api/v1/lab/prompt-history', route => route.fulfill({json:{enabled:false,prompts:[]}}));
  await page.route('**/api/v1/lab/appearances', route => route.fulfill({json:{
    items:[{id:'one',name:'Персонаж из библиотеки',appearance:'Рыжие волосы',portrait:'abc+1',
      outfits:[{name:'Прогулка',description:'Бежевый тренч'}]}]}}));
  await page.route('**/api/v1/lab/prompt', route => {
    expect(route.request().postDataJSON()).not.toHaveProperty('portrait');
    expect(route.request().postDataJSON()).toMatchObject({model,appearance:'Рыжие волосы',outfit:'Бежевый тренч и шарф',art:'cinematic',scene:'Прогулка по набережной'});
    return route.fulfill({json:{id:'draft'}});
  });
  await page.route('**/api/v1/studio/images', route => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({json:{id:'s'+posts.length}});
  });
  await page.route('**/api/v1/studio/images/*', route => route.fulfill({path:'public/portrait.webp'}));
  await page.route('**/api/v1/lab/jobs/*', route => route.fulfill({json:{}}));
  await page.route('**/api/v1/lab/jobs/s3', route => {
    const status=cancelled?'cancelled':'queued';
    return route.fulfill({json:{id:'s3',status,phase:status,metrics:{}}});
  });
  await page.route('**/api/v1/lab/jobs/s3/cancel', route => {
    cancelled=true;
    return route.fulfill({json:{}});
  });
  await page.route('**/api/v1/lab/jobs/*/events', route => {
    const id=route.request().url().split('/').at(-2);
    const status=id==='s3' ? (cancelled?'cancelled':'queued') : 'completed';
    const extra=id==='draft' ? {draft:{positive:'riverside walk'}} : status==='completed' ? {image:id+'.png'} : {};
    return route.fulfill({contentType:'text/event-stream',
      body:'retry: 200\ndata: '+JSON.stringify({id,status,phase:status,metrics:{},...extra})+'\n\n'});
  });
  await reset(page);
  await nav(page,'Студия');
  const studio=page.locator('.studio');
  const button=(name:string)=>studio.getByRole('button',{name,exact:true});
  await expect(button('Создать изображение')).toBeDisabled();
  await button('Открыть «Тестирование ИИ»').click();
  await expect(page.getByRole('button',{name:'Добавить модель',exact:true})).toBeVisible();
  saved=true;
  await nav(page,'Студия');
  await expect(studio.getByLabel('Модель изображения')).toHaveValue('studio');
  await expect(studio.getByLabel('Шаги')).toHaveCount(0);
  await button('Горизонталь').click();
  await button('Создать вместе').click();
  await expect(button('Добавить персонажа из библиотеки')).toBeVisible();
  await button('Быстро').click();
  await button('Выбрать персонажа').click();
  await page.route('**/api/v1/lab/appearances/one/portrait?ref=abc%2B1',route=>route.fulfill({path:'public/portrait.webp'}));
  await page.getByLabel('Персонаж для сцены').selectOption('one');
  await page.getByLabel('Комплект одежды').selectOption({label:'Прогулка'});
  await expect(page.getByLabel('Одежда для этой сцены')).toHaveValue('Бежевый тренч');
  await page.getByLabel('Одежда для этой сцены').fill('Бежевый тренч и шарф');
  await page.getByRole('dialog').screenshot({path:'../docs/screenshots/looks.png',animations:'disabled'});
  await page.getByRole('button',{name:'Подставить внешность'}).click();
  await studio.getByLabel('Описание на русском языке').fill('Прогулка по набережной');
  await studio.getByLabel('Художественный стиль').selectOption('cinematic');
  await page.screenshot({path:'../docs/screenshots/local-studio.png',animations:'disabled'});
  await button('Подготовить промт').click();
  await button('Перенести в поля промта').click();
  await button('Создать изображение').click();
  await expect(studio.getByAltText('Результат генерации')).toHaveAttribute('src','/api/v1/studio/images/s1');
  expect(posts[0]).toMatchObject({allow_ram:false,params:{width:1216,height:832,positive:'riverside walk',steps:22}});
  expect(posts[0]).toMatchObject({gallery:{characters:['Персонаж из библиотеки'],scene:'Прогулка по набережной'}});
  expect(Number.isInteger(posts[0].params.seed)).toBeTruthy();
  const photoReview=await photoFixture(page);
  await button('Обсудить изображение').click();
  const discuss=page.getByRole('dialog',{name:'Обсудить изображение'});
  await discuss.getByRole('button',{name:'Отправить изображение'}).click();
  await expect(discuss.getByLabel('Предложенный промт')).toHaveValue('soft light by the river');
  expect(photoReview.calls[0]).toMatchObject({frame:'s1',scene:'Прогулка по набережной',positive:'riverside walk',mode:'review'});
  await discuss.getByRole('button',{name:'Применить в Студии'}).click();
  await expect(studio.getByLabel('Промт · теги')).toHaveValue('soft light by the river');
  await expect(studio.getByRole('log',{name:'Реплики о сцене'})).toContainText('Добавим мягкий свет.');
  expect(posts).toHaveLength(1);
  await button('Расширенный').click();
  await expect(studio.getByText('Добавить референс',{exact:true})).toBeVisible();
  await button('Портрет из анкеты').click();
  await studio.getByLabel('Чей портрет использовать').selectOption('one');
  await expect(studio.getByLabel('Обработка лица')).toHaveValue('auto');
  await button('Убрать').click();
  await studio.getByLabel('Шаги',{exact:true}).fill('30');
  await studio.getByLabel('Помощник промтов').uncheck();
  await studio.getByLabel('Промт · теги').fill('different');
  await button('Повторить с теми же параметрами').click();
  await expect(studio.getByAltText('Результат генерации')).toHaveAttribute('src','/api/v1/studio/images/s2');
  expect(posts[1]).toEqual(posts[0]);
  await button('Скрыть результат и оставить PNG на диске').click();
  await expect(studio.getByAltText('Результат генерации')).toHaveCount(0);
  await button('Простой').click();
  await studio.getByLabel('Сохранить описание и промты в Галерее').uncheck();
  await button('Создать изображение').click();
  await expect(studio.getByText('Место в очереди · 2')).toBeVisible();
  await nav(page,'Тестирование ИИ');
  await nav(page,'Студия');
  await button('Остановить генерацию').click();
  await expect(studio.getByText('Генерация остановлена')).toBeVisible();
  expect(posts[2]).not.toHaveProperty('gallery');
  expect(posts[2]).toMatchObject({params:{steps:30,positive:'different'}});
  await page.setViewportSize({width:390,height:844});
  await button('Расширенный').click();
  expect(await studio.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBeTruthy();
  expect(errors).toEqual([]);
});

test('local gallery filters, compares, imports and restores a frame without automatic generation', async ({page})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const file='demo.safetensors';
  const binding={profile:'illustrious',components:{checkpoint:file},prompt_style:'auto',defaults:{}};
  const params={positive:'coffee next to a window',negative:'blur',seed:42,width:832,height:1216,steps:24,cfg:5};
  const recipe={binding,params,scene:'Кофе у окна',memory:'gpu',tiled_vae:false,cpu_encoder:false,bf16:false};
  const number={type:'int',min:0,max:10000,step:1};
  let generated=false;
  await page.route('**/api/v1/lab',route=>route.fulfill({json:{
    enabled:true,preferences:{},state:'idle',queue:[],owned:{},gpu:{source:'nvml',total:12288,free:10800},
  }}));
  await page.route('**/api/v1/lab/images',route=>route.fulfill({json:{
    models:{preset:{...binding,display_name:'Окно'}},groups:[{directory:'Checkpoints',files:[{name:file,bytes:1024}]}],
    profiles:{illustrious:{label:'SDXL',style:'tags',slots:{checkpoint:'Checkpoints'},defaults:{...params,steps:30}}},
    constraints:{width:number,height:number,steps:number,seed:number,cfg:{...number,type:'float'}},
  }}));
  await page.route('**/api/v1/lab/prompt-history',route=>route.fulfill({json:{enabled:false,prompts:[]}}));
  await page.route('**/api/v1/studio/images',route=>{generated=true;return route.fulfill({json:{id:'generation'}});});
  const created=1798459200;
  let frames=[
    {id:'a',title:params.positive,model:'Окно',characters:['Алиса'],seed:42,favorite:false,created},
    {id:'b',title:'night',model:'Вечер',characters:[],seed:99,favorite:true,created:created-86400},
    {id:'c',title:'portrait',model:'Портрет',characters:['Соня'],seed:317,favorite:false,created},
  ];
  let imported=false;
  await page.route('**/api/v1/gallery?*',route=>route.fulfill({json:{skipped:0,items:route.request().url().endsWith('true')?
    [{id:'test',imported,created}]:frames}}));
  await page.route('**/api/v1/gallery/import/test',route=>{imported=true;return route.fulfill({json:{id:'copy'}});});
  await page.route('**/api/v1/gallery/*',route=>{
    const req=route.request(),id=req.url().split('/').pop();
    if(req.method()==='PATCH')frames=frames.map(f=>f.id===id?{...f,...req.postDataJSON()}:f);
    if(req.method()==='DELETE')frames=frames.filter(f=>f.id!==id);
    const saved=id==='c'?{...recipe,binding:{...binding,components:{checkpoint:'missing.safetensors'}}}:id==='b'?{...recipe,reference:'frame',strength:65}:recipe;
    return route.fulfill({json:{recipe:saved}});
  });
  const image=(id:string)=>id==='a'?'scenes/window.svg':id==='b'?'scenes/night.svg':'portrait.webp';
  await page.route('**/api/v1/gallery/*/thumbnail?*',route=>route.fulfill({path:'public/'+image(route.request().url().split('/').at(-2)!)}));
  await page.route('**/api/v1/studio/images/*',route=>route.fulfill({path:'public/'+image(route.request().url().split('/').pop()!)}));
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  const active=(await (await page.request.get('/api/v1/state')).json()).character;
  let portraitPosts=0;
  await page.route('**/api/v1/gallery/a/portrait?*',route=>{
    const params=new URL(route.request().url()).searchParams;
    expect(route.request().method()).toBe('POST');
    expect(params.get('owner')).toBe(active.persona_id);
    expect(params.get('version')).toBe(String(active.version));
    expect(params.get('consent')).toBe('true');
    portraitPosts++;
    return route.fulfill({json:{saved:true}});
  });
  await nav(page,'Галерея');
  const area=page.locator('.local-gallery');
  const button=(name:string)=>area.getByRole('button',{name,exact:true});
  const cards=area.locator('article');
  await expect(cards).toHaveCount(3);
  await expect(cards.first().getByRole('img')).toBeVisible();
  await page.screenshot({path:'../docs/screenshots/local-gallery.png',animations:'disabled'});
  await button('Избранное').click();
  await expect(cards).toHaveCount(1);
  await button('Сбросить').click();
  await area.getByRole('combobox',{name:'Персонаж',exact:true}).selectOption('Алиса');
  await expect(cards).toHaveCount(1);
  await button('Сбросить').click();
  await area.getByRole('combobox',{name:'Модель',exact:true}).selectOption('Вечер');
  await expect(cards).toHaveCount(1);
  await button('Сбросить').click();
  await area.getByLabel('Поиск').fill('42');
  await expect(cards).toHaveCount(1);
  await button('Сбросить').click();
  await page.route('**/api/v1/lab/appearances',route=>route.fulfill({json:{items:[{id:'one',name:'Алиса',appearance:'',portrait:'1'}]}}));
  await page.route('**/api/v1/lab/appearances/one/portrait?*',route=>route.fulfill({path:'public/portrait.webp'}));
  await cards.first().getByRole('button',{name:/Открыть/}).click();
  const review=await photoFixture(page);
  await button('Обсудить изображение').click();
  const photoDialog=page.getByRole('dialog',{name:'Обсудить изображение'});
  await photoDialog.getByRole('button',{name:'Отправить изображение'}).click();
  await expect(photoDialog.getByLabel('Предложенный промт')).toBeVisible();
  expect(review.calls[0]).toMatchObject({frame:'a',mode:'review',positive:params.positive,scene:'Кофе у окна',previous:[]});
  await photoDialog.getByRole('button',{name:'Закрыть обсуждение'}).click();
  const savePortrait=button('Сделать основным портретом · Алиса');
  page.once('dialog',d=>d.dismiss());
  await savePortrait.click();
  expect(portraitPosts).toBe(0);
  page.once('dialog',d=>d.accept());
  await savePortrait.click();
  await expect(area.getByRole('dialog').getByRole('status')).toContainText('Портрет сохранён');
  expect(portraitPosts).toBe(1);
  await button('Сравнить с портретом').click();
  await area.getByLabel('Чей портрет использовать').selectOption('one');
  await expect(area.getByAltText('Основной портрет · Алиса')).toBeVisible();
  await area.getByLabel('Узнаю персонажа').selectOption('yes');
  await area.getByLabel('Сцена соблюдена').selectOption('no');
  await button('Следующий кадр').click();
  await expect(area.getByLabel('Узнаю персонажа')).toHaveValue('');
  await expect(area.getByAltText('Основной портрет · Алиса')).toBeVisible();
  await button('Предыдущий кадр').click();
  await expect(area.getByLabel('Сцена соблюдена')).toHaveValue('no');
  await button('Завершить сравнение').click();
  await page.keyboard.press('Escape');
  await button('Для сравнения').first().click();
  await button('Для сравнения').nth(1).click();
  await button('Сравнить · 2 / 2').click();
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByRole('img')).toHaveCount(2);
  await button('На весь экран').click();
  await expect(dialog).toHaveClass(/expanded/);
  await page.keyboard.press('Escape');
  await button('Добавить из тестов').click();
  await button('Добавить в Галерею').click();
  await expect(button('Добавлено')).toBeDisabled();
  await button('Мои работы').click();
  const open=()=>button('Открыть · '+params.positive).click();
  await open();
  await expect(dialog.getByRole('link')).toHaveAttribute('href','/api/v1/studio/images/a');
  await dialog.getByLabel('Персонажи через запятую').fill('Соня');
  await button('Сохранить персонажей').click();
  await expect(cards.first()).toContainText('Соня');
  await dialog.getByRole('button',{name:'Избранное кадра'}).click();
  await expect(dialog.getByRole('button',{name:'Избранное кадра'})).toHaveAttribute('aria-pressed','true');
  await button('Повторить в Студии').click();
  await page.getByText('Применить параметры',{exact:true}).click();
  const studio=page.locator('.studio');
  await expect(studio.getByLabel('Seed',{exact:true})).toHaveValue('42');
  await expect(studio.getByLabel('Шаги',{exact:true})).toHaveValue('24');
  await expect(studio.getByLabel('Промт · теги')).toHaveValue(params.positive);
  await expect(studio.getByLabel('Персонажи для Галереи')).toHaveValue('Соня');
  await nav(page,'Галерея');
  await open();
  await button('Вариация').click();
  await page.getByText('Применить параметры',{exact:true}).click();
  await expect(studio.getByLabel('Seed',{exact:true})).toHaveValue('');
  await nav(page,'Галерея');
  await button('Открыть · night').click();
  await button('Повторить в Студии').click();
  await page.getByText('Применить параметры',{exact:true}).click();
  await expect(studio.getByRole('button',{name:'Создать изображение'})).toBeDisabled();
  await studio.getByLabel('Файл референса').setInputFiles('public/portrait.webp');
  await expect(studio.getByLabel(/Влияние референса/)).toHaveValue('65');
  await expect(studio.getByRole('button',{name:'Создать изображение'})).toBeEnabled();
  await nav(page,'Галерея');
  await button('Открыть · portrait').click();
  await button('Повторить в Студии').click();
  await expect(page.getByText('Применить параметры',{exact:true})).toBeDisabled();
  await page.getByText('Отменить перенос').click();
  await nav(page,'Галерея');
  await open();
  page.once('dialog',d=>d.accept());
  await button('Удалить кадр').click();
  await expect(cards).toHaveCount(2);
  await page.setViewportSize({width:390,height:844});
  expect(await area.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBeTruthy();
  expect(generated).toBeFalsy();
  expect(errors).toEqual([]);
});

test('portrait and changeable outfits persist independently of the avatar', async ({page})=>{
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  await nav(page,'Профиль');
  const tab=page.getByLabel('Разделы профиля').getByRole('button',{name:'Внешность'});
  await tab.click();
  await page.getByLabel('Подтверждаю право использования').check();
  const photo=await readFile('public/portrait.webp');
  await page.getByLabel('Добавить фото').setInputFiles(['first','second'].map(name=>({
    name:name+'.webp',mimeType:'image/webp',buffer:photo,
  })));
  const avatar=page.getByRole('combobox',{name:'Аватар',exact:true});
  const portrait=page.getByRole('combobox',{name:'Основной портрет',exact:true});
  await avatar.selectOption({label:'Референс 1'});
  await portrait.selectOption({label:'Референс 2'});
  const selected=await portrait.inputValue();
  const first=await avatar.inputValue();
  expect(selected).not.toEqual(first);
  await page.getByRole('button',{name:'Добавить комплект'}).click();
  await page.getByLabel('Название комплекта').fill('Париж');
  await page.getByLabel('Одежда и аксессуары').fill('Бежевый тренч');
  await page.getByLabel('Подтверждаю изменения ключевых полей профиля').check();
  await page.getByRole('button',{name:'Сохранить персонажа'}).click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await page.reload();
  await nav(page,'Профиль');
  await tab.click();
  await expect(portrait).toHaveValue(selected);
  await expect(avatar).toHaveValue(first);
  await expect(page.getByLabel('Одежда и аксессуары')).toHaveValue('Бежевый тренч');
});

async function photoFixture(page:Page) {
  const vision='iris:9b',second='amber:12b',text='prose:12b';
  const calls:{mode:string;routes:{vision:string;reply?:string;interpret?:string}[];previous:unknown[];shared:boolean;message:string}[]=[];
  let items:unknown[]=[];
  await page.route('**/api/v1/engines/ollama/models',r=>r.fulfill({json:{catalog:{
    models:[vision,second,text].map(name=>({name,bytes:1024})),
  }}}));
  await page.route('**/api/v1/lab/photo-models',r=>r.fulfill({json:{
    [vision]:{text:true,vision:true,thinking:true},[second]:{text:true,vision:true},[text]:{text:true,vision:false},
  }}));
  await page.route('**/api/v1/lab/photo-presets*',r=>{
    if(r.request().method()==='PUT')items=[r.request().postDataJSON()];
    if(r.request().method()==='DELETE')items=[];
    return r.fulfill({json:{items}});
  });
  await page.route('**/api/v1/lab/reactions',r=>{
    calls.push(r.request().postDataJSON());
    return r.fulfill({json:{id:'photo'+calls.length}});
  });
  await page.route('**/api/v1/lab/jobs/photo*',r=>r.fulfill({json:{deleted:true}}));
  await page.route('**/api/v1/lab/jobs/photo*/events',r=>{
    const input=calls[calls.length-1];
    const answers=input.routes.map((route,i)=>({
      route:i,text:input.mode==='review'?'Добавим мягкий свет.':i?'Тёплый вечер в кафе. Как прошла встреча?':'Уютное место. Что читаешь?',
      positive:'soft light by the river',total_ms:route.interpret?3200:2400,summary:route.interpret?'Спокойная обстановка.':'',observation:route.reply?'Человек в кафе.':'',
      steps:route.reply?[
        {stage:'vision',total_ms:1200,ttft_ms:450,load_ms:100,peak_vram:7300,peak_ram:20000,partial:true,
          brief_attempts:[{tokens:600,chars:1350,issue:'limit'},{tokens:580,chars:4200,issue:'characters'}]},
        ...(route.interpret?[{stage:'interpret',total_ms:800,ttft_ms:100,load_ms:0,peak_vram:7300,peak_ram:20000,
          warm:true,brief_attempts:[{tokens:12,chars:21}]}]:[]),
        {stage:'reply',total_ms:1200,ttft_ms:300,load_ms:250,peak_vram:7400,peak_ram:21500},
      ]:[{stage:'direct',total_ms:2400,ttft_ms:750,load_ms:450,peak_vram:7400,peak_ram:21500}],
      passed:true,expected:'blue red',
    })).reverse();
    return r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({...{status:'completed',phase:'completed'},
      answers,blind:input.mode==='compare'})+'\n\n'});
  });
  return {calls,vision,second,text,getPresets:()=>items};
}

test('photo session checks vision, compares complete routes blind and continues privately',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const {calls,vision,second,text,getPresets}=await photoFixture(page);
  await page.route('**/api/v1/lab',r=>r.fulfill({json:{
    enabled:true,preferences:{selection:vision},state:'idle',owned:{},gpu:{source:'nvml',total:12288,free:10800},queue:[],
  }}));
  await reset(page);
  await nav(page,'Тестирование ИИ');
  await page.getByRole('button',{name:'Реакции на фото'}).click();
  await page.getByRole('button',{name:'Выбрать фото и обсудить'}).click();
  const box=page.getByRole('dialog',{name:'Обсудить изображение'});
  const button=(name:string)=>box.getByRole('button',{name,exact:true});
  await expect(box.getByLabel('Модель со зрением')).toHaveValue(vision);
  await box.getByText('Тест модели зрения').click();
  await button('Проверить зрение').click();
  await expect(box.getByText('Оба цвета распознаны')).toBeVisible();
  expect(calls[0]).not.toHaveProperty('data');
  await box.getByLabel('Фотография с компьютера').setInputFiles('public/portrait.webp');
  await expect(button('Отправить изображение')).toBeDisabled();
  await box.getByLabel('У меня есть право').check();
  await button('Сравнить реакции').click();
  await expect(box.getByLabel('Модель со зрением').last()).toHaveValue(second);
  await box.getByText('Дополнительный контекст · необязательно',{exact:true}).click();
  await box.getByLabel('Роль собеседника').fill('Друг из книжного клуба');
  await box.getByText('Дополнительный контекст · необязательно',{exact:true}).click();
  await box.getByLabel('Общее сообщение').fill('Как тебе это кафе?');
  await page.setViewportSize({width:1440,height:1340});
  await box.evaluate(el=>{el.scrollTop=0;});
  await box.screenshot({path:'../docs/screenshots/photo-reactions.png',animations:'disabled'});
  await button('Начать сравнение').click();
  await expect(button('Показать модели')).toBeVisible();
  expect(calls[1]).toMatchObject({mode:'compare',blind:true,shared:false,context:{role:'Друг из книжного клуба'},
    routes:[{vision},{vision:second}],previous:[]});
  expect(await box.locator('.photo-results').innerText()).not.toContain(vision);
  await box.getByText('Оценки и заметки').first().click();
  await box.getByLabel('Естественность').first().selectOption('5');
  await box.getByLabel('Моя заметка').first().fill('Хороший ответ');
  await button('Выбрать ответ 1').click();
  await expect(box.locator('.photo-results')).toContainText(second);
  await button('Продолжить с этой связкой').first().click();
  await box.getByLabel('Ваше сообщение').fill('Мне понравился интерьер');
  await button('Продолжить обсуждение').click();
  await expect(button('Повторить ответ')).toBeVisible();
  expect(calls[2]).not.toHaveProperty('data');
  expect(calls[2]).toMatchObject({followup:{reaction:'Тёплый вечер в кафе. Как прошла встреча?'},routes:[{vision:second}],previous:[{message:'Как тебе это кафе?',reply:'Тёплый вечер в кафе. Как прошла встреча?'}]});
  await button('Сравнить реакции').click();
  await box.getByLabel('Режим обработки фото').first().selectOption('3');
  await box.getByLabel('Осмысление ситуации').selectOption(vision);
  await box.getByLabel('Формирование ответа').first().selectOption(text);
  await box.getByLabel('Режим обработки фото').last().selectOption('2');
  await box.getByLabel('Визуальный анализ').last().selectOption(second);
  await box.getByLabel('Одно описание для всех').check();
  await box.getByText(/Конфигурации и сценарии/).click();
  await box.getByLabel('Название конфигурации').fill('Кафе');
  await button('Сохранить конфигурацию').click();
  await expect(box.getByText('Конфигурация сохранена.')).toBeVisible();
  expect(getPresets()[0]).not.toHaveProperty('context');
  expect(getPresets()[0]).not.toHaveProperty('data');
  await button('Начать сравнение').click();
  await expect(button('Показать модели')).toBeVisible();
  await expect(box.getByText(/Описание неполное/)).toHaveCount(0);
  expect(calls[3]).toMatchObject({shared:true,routes:[{vision:second,interpret:vision,reply:text},{vision:second,reply:vision}]});
  await page.setViewportSize({width:390,height:844});
  expect(await box.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBeTruthy();
  await button('Закрыть обсуждение').click();
  expect(errors).toEqual([]);
});

test('photo failure keeps analysis, allows editing the failed step and forgets stale errors',async({page})=>{
  const {calls,vision,second}=await photoFixture(page);
  await page.route('**/api/v1/lab',r=>r.fulfill({json:{
    enabled:true,preferences:{selection:vision},state:'idle',owned:{},gpu:{source:'nvml',total:12288,free:10800},queue:[],
  }}));
  const retry='d'.repeat(32);
  await page.route('**/api/v1/lab/jobs/photo1/events',r=>r.fulfill({contentType:'text/event-stream',
    body:'data: '+JSON.stringify({status:'failed',phase:'failed',route:0,stage:'reply',retry,model:vision,
      error:'Лимит ответа исчерпан (600 токенов). Видимого текста нет. Увеличьте лимит ответа.',
      progress:[{route:0,stage:'vision',text:'Вечер, свет фонарей.'},{route:0,stage:'interpret',text:'Разговор в кафе.'}]
    })+'\n\n'}));
  await reset(page);
  await nav(page,'Тестирование ИИ');
  await page.getByRole('button',{name:'Реакции на фото'}).click();
  await page.getByRole('button',{name:'Выбрать фото и обсудить'}).click();
  const box=page.getByRole('dialog',{name:'Обсудить изображение'});
  await box.getByLabel('Фотография с компьютера').setInputFiles('public/portrait.webp');
  await box.getByLabel('У меня есть право').check();
  await box.getByLabel('Режим обработки фото').selectOption('3');
  await box.getByLabel('Ваше сообщение').fill('Что думаешь о свете?');
  const submit=box.getByRole('button',{name:'Отправить изображение'});
  const knobs=box.locator('.photo-tune').last();
  await knobs.locator('summary').click();
  await knobs.getByLabel('Контекст').fill('2048');
  await knobs.getByLabel('Лимит ответа').fill('2048');
  await expect(submit).toBeDisabled();
  await knobs.getByLabel('Лимит ответа').fill('600');
  await knobs.getByLabel('Размышление').selectOption('on');
  await submit.click();
  const alert=box.getByRole('alert');
  await expect(alert).toContainText(vision);
  await expect(alert).toContainText('Лимит ответа исчерпан');
  await box.getByText('Визуальный анализ · готово').click();
  await expect(box.getByText('Вечер, свет фонарей.')).toBeVisible();
  await page.setViewportSize({width:1400,height:1900});
  await box.evaluate(el=>{el.scrollTop=0;});
  await box.screenshot({path:'../docs/screenshots/photo-retry.png',animations:'disabled'});
  await box.getByLabel('Формирование ответа').selectOption(second);
  await expect(alert).toHaveCount(0);
  await expect(knobs.getByLabel('Размышление')).toHaveCount(0);
  await knobs.getByLabel('Лимит ответа').fill('1024');
  await page.setViewportSize({width:390,height:844});
  expect(await box.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBeTruthy();
  await box.getByRole('button',{name:'Повторить этап · Ответ'}).click();
  await expect(box.getByText('Уютное место. Что читаешь?')).toBeVisible();
  await expect(box.getByText(/Описание неполное/)).toBeVisible();
  await box.getByText(/Весь цикл ·/).first().click();
  await expect(box.getByText(/600 ток. · 1350 симв. · достигнут лимит токенов/)).toBeVisible();
  await expect(box.getByText(/Запрос краткой версии · 580 ток. · 4200 симв. · больше 4000 символов/)).toBeVisible();
  await page.setViewportSize({width:1400,height:1100});
  await box.locator('.comparison-grid').screenshot({path:'../docs/screenshots/photo-brief.png',animations:'disabled'});
  expect(calls[0]).toMatchObject({routes:[{settings:{reply:{num_ctx:2048,num_predict:600,thinking:'on'}}}]});
  expect(calls[1]).toMatchObject({retry,routes:[{vision,reply:second,settings:{reply:{num_predict:1024,thinking:'off'}}}],
    message:'Что думаешь о свете?'});
});

test('character dialogue chooses local models, previews a photo and follows up in the same chat', async ({page})=>{
  const model='example:local', vision='vision:local';
  let config: {model:string;vision:string}|null=null;
  const messages:{id:string;role:string;content:string;photo_id?:string;provider:string;created_at:string;source?:string}[]=[];
  const sent: {content:string;model:string;photo?:string;consent?:boolean}[]=[];
  await page.route('**/api/v1/lab',route=>route.fulfill({json:{enabled:true,preferences:{monitor:false,selection:model},
    state:'idle',queue:[],gpu:{source:'nvml',total:12288,free:9920},owned:{}}}));
  await page.route('**/api/v1/engines/ollama/models',route=>route.fulfill({
    json:{catalog:{models:[model,vision].map(name=>({name,bytes:1024}))}}}));
  await page.route('**/api/v1/chat/settings',route=>{
    const body=route.request().postDataJSON();
    expect(body.persona_id).toBeTruthy();
    config=body.model?body:null;
    return route.fulfill({json:config});
  });
  await page.route('**/api/v1/state', async route=>{
    const response=await route.fetch();
    const data=await response.json();
    if(!data.messages) return route.fulfill({response});
    return route.fulfill({json:{...data,chat:config,messages:[...data.messages,...messages]}});
  });
  await page.route('**/api/v1/messages',route=>{
    const body=route.request().postDataJSON();
    sent.push(body);
    const id=String(sent.length);
    const meta={created_at:new Date().toISOString(),provider:'ollama'};
    messages.push({...meta,id,role:'user',content:body.content,photo_id:body.photo?'fixture':undefined});
    messages.push({...meta,id:'r'+id,role:'assistant',content:body.photo?'Какие яркие краски!':'Мне нравится синий.',source:id});
    return route.fulfill({json:{id,kind:'chat',local:true,status:'running',text:''}});
  });
  await page.route('**/api/v1/jobs/*/events',route=>{
    const id=route.request().url().split('/').at(-2);
    return route.fulfill({contentType:'text/event-stream',
      body:'data: '+JSON.stringify({id,kind:'chat',local:true,status:'completed',text:''})+'\n\n'});
  });
  await page.route('**/api/v1/messages/1/photo',async route=>route.fulfill({
    contentType:'image/webp',body:await readFile('public/portrait.webp')}));
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await page.getByRole('button',{name:'Модели чата'}).click();
  const dialog=page.getByRole('dialog',{name:'Модели чата'});
  await dialog.getByText('Обновить список',{exact:true}).click();
  await dialog.getByLabel('Модель зрения').selectOption(vision);
  await dialog.getByText('Включить Ollama').click();
  await expect(page.getByText('Ollama · '+model)).toBeVisible();
  await page.getByLabel('Фотография для чата').setInputFiles('public/portrait.webp');
  const send=page.getByRole('button',{name:'Отправить',exact:true});
  await expect(page.getByAltText('Фото перед отправкой')).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByLabel(/У меня есть право/).check();
  await send.click();
  await expect(page.getByText('Какие яркие краски!')).toBeVisible();
  expect(sent[0]).toMatchObject({content:'',model,consent:true,photo:expect.any(String)});
  await page.getByRole('textbox',{name:'Сообщение'}).fill('А какой цвет тебе нравится?');
  await send.click();
  await expect(page.getByText('Мне нравится синий.')).toBeVisible();
  expect(sent[1].photo).toBeUndefined();
  await page.setViewportSize({width:1280,height:720});
  await expect(page.getByText('Мне нравится синий.')).toBeInViewport();
  await page.setViewportSize({width:1440,height:1040});
  await expect(page.getByText('Мне нравится синий.')).toBeInViewport();
  await page.screenshot({path:'../docs/screenshots/local-dialogue.png'});
  await page.route('**/api/v1/gallery?*',r=>r.fulfill({json:{skipped:0,items:[
    {id:'sample',title:'Снимок',created:1798459200,characters:[],favorite:false},
  ]}}));
  await page.route('**/api/v1/gallery/sample',r=>r.fulfill({json:{recipe:null}}));
  for (const url of ['gallery/sample/thumbnail?*','studio/images/sample']) {
    await page.route('**/api/v1/'+url,async r=>r.fulfill({contentType:'image/webp',body:await readFile('public/portrait.webp')}));
  }
  await nav(page,'Галерея');
  await page.getByRole('button',{name:'Открыть · Снимок'}).click();
  await page.getByRole('button',{name:'Прикрепить в чат · Алиса'}).click();
  await expect(page.getByAltText('Фото перед отправкой')).toBeVisible();
  expect(sent).toHaveLength(2);
  await expect(send).toBeDisabled();
  await page.getByRole('button',{name:'Убрать фото'}).click();
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.locator('main.chat').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.getByRole('button',{name:'Модели чата'}).click();
  await dialog.getByText('Вернуться в демо').click();
  await expect(page.getByRole('button',{name:'Прикрепить фото'})).toHaveCount(0);
});

test('sidebar temperatures follow fresh readings and missing sensors keep the monitor usable', async ({ page }) => {
  let available = true;
  await page.route('**/api/v1/lab', route => route.fulfill({ json: {
    enabled: true, preferences: { monitor: true, keep_alive: 120 }, state: 'idle', queue: [], owned: {},
    ram_total: 65536, ram_free: 45000, cpu: 23.2, disk_free: 270000, vram_reserve: 1024, ram_reserve: 8192,
    gpu: { source: 'nvml', total: 12288, free: 2765, temperature: 65, load: 87, name: 'NVIDIA · тест' },
    temperatures: available ? { cpu: 54, hotspot: 78, vram: 72, vram_source: 'NVML' } : {},
  } }));
  await reset(page);
  await page.getByRole('button', { name: 'Открыть демо' }).click();
  const panel = page.getByRole('button', { name: 'Открыть монитор ресурсов' });
  await expect(panel).toContainText('87% · 65 °C');
  await expect(panel).toContainText('Hot Spot 78 °C');
  await expect(panel).toContainText('VRAM 9.3 ГиБ · 72 °C');
  await expect(panel).toContainText('CPU 23% · 54 °C');
  await panel.screenshot({path: '../docs/screenshots/temperatures.png'});
  await page.setViewportSize({ width: 980, height: 768 });
  await expect(panel).toBeInViewport();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.click();
  const area = page.locator('.lab');
  await expect(area.getByText('72 °C · NVML')).toBeVisible();
  await area.getByText('Как подключить датчики температуры').click();
  await expect(area.getByText(/Shared Memory Support/)).toBeVisible();
  available = false;
  await expect(panel).toContainText('Hot Spot —', { timeout: 8000 });
  await expect(panel).toContainText('CPU 23% · —');
  await expect(panel).toContainText('VRAM 9.3 ГиБ · —');
  await expect(panel).toContainText('87% · 65 °C');
  await expect(area.getByText('72 °C · NVML')).toHaveCount(0);
});

test('long conversation pages, context peaks and approval of a sourced episode', async ({page}) => {
  const created_at = '2026-12-31T12:00:00Z';
  const latest = [
    {id:'m4',role:'user',content:'Я наконец-то разобрал последнюю коробку.',created_at},
    {id:'m5',role:'assistant',content:'Как здорово! Что тебе больше всего нравится в новом доме?',created_at,
      usage:{prompt:1782,context:4096,history:16,memories:2,peak_ram:20480,peak_vram:8192}},
  ];
  const older = [{id:'m1',role:'user',content:'В субботу переезжаю в Казань.',created_at}];
  let note = {id:'draft1',status:'draft',pinned:false,source:'m1',content:'В субботу переезд в Казань.',
    keywords:'новоселье, квартира',category:'Резюме',created_at};
  await page.route('**/api/v1/state', async route=>{
    const response=await route.fetch();
    const data=await response.json();
    if (!data.character) return route.fulfill({response});
    return route.fulfill({json:{...data,chat:{model:'Пример · локальная модель'},messages:latest,
      older:true,newer:false,memories:[note]}});
  });
  await page.route('**/api/v1/messages?*',route=>{
    const params=new URL(route.request().url()).searchParams;
    expect(params.get('persona')).toBeTruthy();
    const past = params.get('before')==='m4';
    return route.fulfill({json:{messages:past?older:latest,older:!past,newer:past}});
  });
  await page.route('**/api/v1/memories/draft1/sources', route=>route.fulfill({json:older}));
  await page.route('**/api/v1/memories/draft1',route=>{
    note={...note,...route.request().postDataJSON(),status:'confirmed'};
    return route.fulfill({json:note});
  });
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('Раньше').click();
  await expect(page.getByText(older[0].content)).toBeVisible();
  await expect(page.getByText(latest[0].content)).toHaveCount(0);
  await button('Позже').click();
  await button('Раньше').click();
  await button('К последним').click();
  await page.getByRole('button',{name:/Контекст 44/}).click();
  const modal=page.getByRole('dialog');
  await expect(modal).toContainText('1782 из 4096');
  await expect(modal).toContainText('8.0 ГиБ');
  await expect(modal).toContainText('20.0 ГиБ');
  await modal.getByLabel('Закрыть').click();
  await page.screenshot({path:'../docs/screenshots/context-028.png'});
  await button('В память · 1').click();
  await expect(page.getByText(/На проверке/)).toBeVisible();
  await button('Показать источник').click();
  await expect(modal).toContainText(older[0].content);
  await modal.getByLabel('Закрыть').click();
  await page.setViewportSize({width:1280,height:720});
  await page.screenshot({path:'../docs/screenshots/memory-028.png'});
  await button('Проверить').click();
  await page.getByLabel('Текст записи').fill('Переехал в Казань.');
  await button('Сохранить запись').click();
  await expect(page.getByText('Переехал в Казань.')).toBeVisible();
  expect(note.source).toBe('m1');
  expect(note.keywords).toContain('новоселье');
  await nav(page,'Чат');
  await expect(button('В память · 1')).toHaveCount(0);
});

test('photo followups reuse the observation and character chat stays separate',async({page})=>{
  const {calls,vision}=await photoFixture(page);
  await page.route('**/api/v1/engines/ollama/models',r=>r.fulfill({status:409,json:{code:'engine_busy',message:'Занято'}}),{times:1});
  await page.route('**/api/v1/lab',r=>r.fulfill({json:{
    enabled:true,preferences:{selection:vision},state:'idle',owned:{},gpu:{source:'nvml',total:12288,free:10800},queue:[],
  }}));
  const sent:object[]=[],messages:object[]=[];
  await page.route('**/api/v1/state', async route=>{
    const data=await (await route.fetch()).json();
    return route.fulfill({json:{...data,chat:data.character?{model:'prose:12b',vision}:null,messages}});
  });
  await page.route('**/api/v1/messages',route=>{
    const body=route.request().postDataJSON();
    sent.push(body);
    const id=String(sent.length);
    const meta={created_at:new Date().toISOString(),provider:'ollama'};
    messages.push({...meta,id,role:'user',content:body.content});
    messages.push({...meta,id:'r'+id,role:'assistant',content:'Ответ персонажа '+id,source:id});
    return route.fulfill({json:{id,kind:'chat',local:true,status:'running',text:''}});
  });
  await page.route('**/api/v1/jobs/*/events',r=>r.fulfill({contentType:'text/event-stream',
    body:'data: '+JSON.stringify({id:r.request().url().split('/').at(-2),kind:'chat',local:true,status:'completed',text:''})+'\n\n'}));
  await reset(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await page.getByLabel('Сообщение',{exact:true}).fill('Черновик чата');
  await nav(page,'Тестирование ИИ');
  await page.getByRole('button',{name:'Реакции на фото'}).click();
  await page.getByRole('button',{name:'Выбрать фото и обсудить'}).click();
  const box=page.getByRole('dialog',{name:'Обсудить изображение'});
  const button=(name:string)=>box.getByRole('button',{name,exact:true});
  await expect(box.getByText(/Повторим проверку/)).toBeVisible();
  await expect(box.getByLabel('Модель со зрением')).toHaveValue(vision);
  await box.getByLabel('Фотография с компьютера').setInputFiles('public/portrait.webp');
  await box.getByLabel('У меня есть право').check();
  await box.getByLabel('Режим обработки фото').selectOption('3');
  await button('Отправить изображение').click();
  for(let n=1;n<4;n++){
    await box.getByLabel('Ваше сообщение').fill('Личная реплика '+n);
    await button('Продолжить обсуждение').click();
    await expect(button('Рассмотреть ещё раз')).toBeVisible();
    expect(calls[n]).toMatchObject({followup:{observation:'Человек в кафе.'}});
    expect(calls[n].previous).toHaveLength(n);
    expect(calls[n]).not.toHaveProperty('data');
    expect(calls[n]).not.toHaveProperty('frame');
  }
  await box.getByLabel('Ваше сообщение').fill('А что на столе?');
  await button('Рассмотреть ещё раз').click();
  await expect(button('Продолжить обсуждение')).toBeDisabled();
  expect(calls[4]).toHaveProperty('data');
  expect(calls[4].previous).toHaveLength(2);
  expect(sent).toHaveLength(0);
  await button('С персонажем').click();
  await box.getByLabel('Сообщение персонажу').fill('Посмотри');
  await button('Отправить фото персонажу').click();
  await expect(box.getByText('Ответ персонажа 1')).toBeVisible();
  expect(sent[0]).toMatchObject({photo:expect.any(String),consent:true,content:'Посмотри',model:'prose:12b',persona_id:expect.any(String)});
  expect(JSON.stringify(sent)).not.toContain('Личная реплика');
  await box.getByLabel('Сообщение персонажу').fill('Пойдём туда?');
  await button('Отправить сообщение').click();
  await expect(box.getByText('Ответ персонажа 2')).toBeVisible();
  expect(sent[1]).toMatchObject({picture:'text',content:'Пойдём туда?'});
  expect(sent[1]).not.toHaveProperty('photo');
  await box.screenshot({path:'../docs/screenshots/photo-chat-033.png',animations:'disabled'});
  await button('Продолжить в основном чате').click();
  await expect(page.getByLabel('Сообщение',{exact:true})).toHaveValue('Черновик чата');
  await expect(page.getByText('Ответ персонажа 2')).toBeVisible();
});

test('image favorites are shared, searchable and restore the last selection per view',async({page})=>{
  await page.route('**/api/v1/lab',r=>r.fulfill({json:{enabled:true,preferences:{},state:'idle',owned:{},gpu:{source:'nvml',total:12288,free:10800},queue:[]}}));
  const number={type:'int',min:0,max:9007199254740991,step:1};
  const picks:{favorites:string[];last:Record<string,string>}={favorites:[],last:{studio:'b'}};
  const preset=(name:string,file:string)=>({profile:'illustrious',components:{checkpoint:file+'.safetensors'},defaults:{},display_name:name});
  await page.route('**/api/v1/lab/images',r=>r.fulfill({json:{
    picks,models:{a:preset('Акварель','a'),b:preset('Графика','b'),c:preset('Сказка','c')},
    profiles:{illustrious:{label:'SDXL',style:'tags',slots:{checkpoint:'Checkpoints'},
      defaults:{width:832,height:1216,steps:26,seed:0,negative:'',cfg:4.5}}},
    groups:[{directory:'Checkpoints',files:['a','b','c'].map(key=>({name:key+'.safetensors',bytes:1024}))}],
    notes:{'Checkpoints/c.safetensors':'Хорошо рисует лес и горы.'},
    constraints:{width:number,height:number,steps:number,seed:number,cfg:{...number,type:'float'}},
  }}));
  await page.route('**/api/v1/lab/models/picks',r=>{
    const {view,id,favorite}=r.request().postDataJSON();
    if(view)picks.last[view]=id;
    else picks.favorites=favorite?[id]:[];
    return r.fulfill({json:picks});
  });
  await reset(page);
  await nav(page,'Тестирование ИИ');
  await page.getByRole('button',{name:'Изображения',exact:true}).click();
  const lab=page.getByRole('combobox',{name:'Мои модели',exact:true});
  await lab.selectOption('c');
  await page.getByRole('button',{name:'Добавить в избранное',exact:true}).click();
  await expect(lab.locator('optgroup').first().locator('option')).toHaveText('Сказка');
  await page.getByRole('button',{name:'Поиск и избранное'}).click();
  await page.getByLabel('Только избранные').check();
  await page.getByLabel('Поиск модели изображения').fill('ГОРЫ');
  await expect(lab.locator('option')).toHaveCount(2);
  await page.locator('.lab-selector').screenshot({path:'../docs/screenshots/picks-033.png',animations:'disabled'});
  await nav(page,'Студия');
  const studio=page.getByRole('combobox',{name:'Модель изображения',exact:true});
  await expect(studio).toHaveValue('b');
  await studio.selectOption('c');
  await page.getByRole('button',{name:'Убрать из избранного',exact:true}).click();
  await expect(studio.locator('optgroup')).toHaveCount(0);
  await nav(page,'Тестирование ИИ');
  await expect(lab).toHaveValue('c');
  await expect(lab.locator('optgroup')).toHaveCount(0);
  await page.reload();
  await nav(page,'Тестирование ИИ');
  await page.getByRole('button',{name:'Изображения',exact:true}).click();
  await expect(lab).toHaveValue('c');
});

import { expect, test, type Page } from '@playwright/test';

const title = 'Помощник создания персонажа';
const idea = 'Мира, реставратор. Мы соседи, оба любим море.';
const reply = 'Пусть Мира собирает старые карты. Как вы познакомились?';
const sample = {
  name:'Мира', age:29, description:'Реставратор старых карт', personality:'Наблюдательная, любит спорить.',
  speech:'Шутит коротко и по делу.', interests:'Море, старые карты', biography:'Выросла у маяка.',
  relationship:'Соседи, однажды вместе чинили лодку.', greeting:'Ну что, капитан, лодка ещё на плаву?',
  system_prompt:'Говори от первого лица, с лёгкой иронией.', humor:76, empathy:68, confidence:74,
  warmth:77, initiative:72, romance:37, independence:80, seriousness:47, talkative:65,
};
async function setup(page:Page) {
  const calls:Record<string, unknown>[] = [];
  await page.route('**/api/v1/lab', route => route.fulfill({ json:{
    enabled:true, preferences:{selection:'fixture:text'}, state:'idle', queue:[], owned:{}, ram_total:65536,
    ram_free:45000, cpu:7, disk_free:270000, vram_reserve:1024, ram_reserve:8192,
    gpu:{source:'nvml',total:12288,free:10240,name:'GPU · тест'},
  }}));
  await page.route('**/api/v1/lab/persona',route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({json:{id:'author'}});
  });
  await page.route('**/api/v1/lab/jobs/author',route => route.fulfill({json:{}}));
  await page.route('**/api/v1/lab/jobs/author/events',route => {
    const req = calls.at(-1)!;
    const draft = req.action === 'discuss' ? {reply} : req.target === 'speech' ?
      {speech:'Говорит спокойно и образно.', humor:1, personality:'лишнее'} : sample;
    const result = req.message === 'ошибка' ? {status:'failed',error:'Проверьте модель.'} : {status:'completed',draft};
    return route.fulfill({contentType:'text/event-stream',body:'data: ' + JSON.stringify(result) + '\n\n'});
  });
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.goto('/');
  return calls;
}

test('persona assistant discusses a first character and saves the reviewed wizard fields', async ({page}) => {
  const calls = await setup(page);
  await page.getByRole('button',{name:'Создать персонажа'}).click();
  await page.getByRole('button',{name:title}).click();
  const dialog = page.getByRole('dialog',{name:title});
  const message = dialog.getByLabel('Замысел или пожелание');
  await expect(dialog.getByText('Заполнить анкету')).toBeDisabled();
  await message.fill(idea);
  await dialog.getByText('Обсудить идею').click();
  await expect(dialog.getByText(reply)).toBeVisible();
  await expect(dialog.getByLabel('Имя',{exact:true})).toHaveValue('');
  await message.fill('Вместе чинили лодку.');
  await dialog.getByText('Заполнить анкету').click();
  await expect(dialog.getByLabel('Имя',{exact:true})).toHaveValue(sample.name);
  expect(calls[1]).toMatchObject({model:'fixture:text',previous:[{message:idea, reply}],message:'Вместе чинили лодку.'});
  await page.screenshot({path:'../docs/screenshots/persona-029.png',animations:'disabled'});
  await dialog.getByLabel('Характер',{exact:true}).fill('Увлечённая.');
  await dialog.getByLabel('Закрепить · Характер').click();
  await dialog.getByLabel('Что изменить').selectOption('speech');
  await message.fill('Спокойнее');
  await dialog.getByText('Переработать поле').click();
  await expect(dialog.getByLabel('Манера речи',{exact:true})).toHaveValue('Говорит спокойно и образно.');
  expect(calls[2]).toMatchObject({target:'speech',locked:['personality'],current:{personality:'Увлечённая.'}});
  await expect(dialog.getByLabel('Характер',{exact:true})).toHaveValue('Увлечённая.');
  await expect(dialog.getByLabel('Юмор · 76')).toHaveValue('76');
  await dialog.getByLabel('Вернуть · Интересы').click();
  await expect(dialog.getByLabel('Интересы',{exact:true})).toHaveValue('');
  await dialog.getByText('Перенести в анкету').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'Предпросмотр'}).click();
  await page.getByRole('button',{name:'Сохранить персонажа'}).click();
  await expect(page.getByText(sample.greeting,{exact:true})).toBeVisible();
  await page.reload();
  await page.getByRole('navigation').getByText('Профиль').click();
  await expect(page.getByLabel('System Prompt')).toHaveValue(sample.system_prompt);
  await expect(page.getByLabel('Краткое описание')).toHaveValue(sample.description);
  await expect(page.getByLabel('Юмор',{exact:true})).toHaveValue('76');
  await expect(page.getByRole('textbox',{name:'Характер',exact:true})).toHaveValue('Увлечённая.');
});

test('persona assistant respects existing profile, cancellation of edits and narrow windows',async ({page}) => {
  const calls = await setup(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  await page.getByRole('navigation').getByText('Профиль').click();
  const open = page.getByRole('button',{name:title});
  const original = await page.getByRole('textbox',{name:'Характер',exact:true}).inputValue();
  await open.click();
  const dialog = page.getByRole('dialog',{name:title});
  await dialog.getByLabel('Закрепить · Характер').click();
  await dialog.getByLabel('Замысел или пожелание').fill('ошибка');
  await dialog.getByText('Заполнить анкету').click();
  await expect(dialog.getByRole('alert')).toHaveText('Проверьте модель.');
  await dialog.getByLabel('Замысел или пожелание').fill(idea);
  await dialog.getByText('Заполнить анкету').click();
  await expect(dialog.getByLabel('Краткое описание',{exact:true})).toHaveValue(sample.description);
  expect(calls[1]).toMatchObject({locked:['name','age','personality']});
  expect(calls[1].current).not.toHaveProperty('references');
  await expect(dialog.getByLabel('Характер',{exact:true})).toHaveValue(original);
  await expect(dialog.getByLabel('Имя',{exact:true})).toHaveValue('Алиса');
  await page.setViewportSize({width:390,height:720});
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  page.once('dialog', d=>d.accept());
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('textbox',{name:'Характер',exact:true})).toHaveValue(original);
  await page.setViewportSize({width:1280,height:720});
  await open.click();
  await expect(dialog.getByLabel('Замысел или пожелание')).toHaveValue('');
  await dialog.getByText('Заполнить анкету').click();
  await expect(dialog.getByLabel('Краткое описание',{exact:true})).toHaveValue(sample.description);
  await dialog.getByText('Перенести в анкету').click();
  await expect(page.getByLabel('Активный персонаж')).toBeDisabled();
  await page.getByRole('button',{name:'Сохранить персонажа'}).click();
  await expect(page.getByRole('status')).toContainText('Профиль сохранён');
  await page.reload();
  await page.getByRole('navigation').getByText('Профиль').click();
  await expect(page.getByLabel('System Prompt')).toHaveValue(sample.system_prompt);
});

test('new persona from a blank idea keeps the original persona and starts with its own greeting',async ({page}) => {
  const calls = await setup(page);
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  await page.getByRole('navigation').getByText('Профиль').click();
  const original = await page.getByLabel('Активный персонаж').inputValue();
  await page.getByRole('button',{name:'Новый персонаж'}).click();
  await page.getByText('Создать с помощником').click();
  const dialog = page.getByRole('dialog',{name:title});
  await dialog.getByLabel('Замысел или пожелание').fill(idea);
  await dialog.getByText('Заполнить анкету').click();
  await expect(dialog.getByLabel('Имя',{exact:true})).toHaveValue('Мира');
  expect(calls[0].current).toMatchObject({name:'', biography:'', description:'', system_prompt:''});
  await dialog.getByLabel('Приветствие',{exact:true}).fill('Привет, сосед!');
  await dialog.getByRole('button',{name:'Создать персонажа'}).click();
  await expect(page.getByLabel('Активный персонаж').locator('option:checked')).toHaveText('Мира');
  await page.getByRole('navigation').getByText('Чат',{exact:true}).click();
  await expect(page.getByText('Привет, сосед!',{exact:true})).toBeVisible();
  await page.getByRole('navigation').getByText('Профиль').click();
  await page.getByLabel('Активный персонаж').selectOption(original);
  await expect(page.getByRole('textbox',{name:'Имя',exact:true})).toHaveValue('Алиса');
});

import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('visualize a specific reply from an old page, refine it and compare face passes without losing text',async ({page})=>{
  const model='local:chat';
  const chat={model,pictures:{model:'studio',portrait:'p1',crop:{x:10,y:15,side:80}}};
  const meta={created_at:new Date().toISOString(),role:'assistant',provider:'ollama'};
  const messages:object[]=[{...meta,id:'now',content:'Мы уже дома.'}];
  const sent:{content:string;scene_from?:string;compare_face?:string}[]=[];
  const old='Сижу на балконе маленького кафе в Париже, пью кофе и любуюсь закатом.';
  await page.route('**/api/v1/state', async route=>{
    const response=await route.fetch();
    const data=await response.json();
    if(!data.character) return route.fulfill({response});
    return route.fulfill({json:{...data,chat,character:{...data.character,portrait_reference_id:'p1'},messages,older:true}});
  });
  await page.route('**/api/v1/messages?*',route=>route.fulfill({json:{
    messages:[{...meta,id:'request',role:'user',content:'Как проходит вечер?'},{...meta,id:'past',content:old}],
    newer:true,older:false,
  }}));
  await page.route('**/api/v1/messages',route=>{
    const body=route.request().postDataJSON();
    sent.push(body);
    const id=String(sent.length);
    messages.push({...meta,id,role:'user',content:body.content || 'Увидеть эту сцену',scene_excerpt:body.scene_from==='past'?old:undefined});
    messages.push({...meta,id:'r'+id,source:id,generated:true,photo_id:'image',content:'Вот мой снимок.',comparison:{
      original:'scene',final:'result',crop:chat.pictures.crop,area:chat.pictures.crop,portrait:'p1',seed:1234,
      strength:80,denoise:40,adapter:body.compare_face?'plus_face':'plus',other:body.compare_face?'prior':null,
    }});
    return route.fulfill({json:{id,kind:'chat',local:true,status:'running',text:''}});
  });
  await page.route('**/api/v1/jobs/*/events',route=>{
    const id=route.request().url().split('/').at(-2);
    return route.fulfill({contentType:'text/event-stream',
      body:'data: '+JSON.stringify({id,kind:'chat',local:true,status:'completed',text:''})+'\n\n'});
  });
  for (const path of ['messages/*/photo','references/*','studio/images/*']) {
    await page.route('**/api/v1/'+path,async route=>route.fulfill({
      contentType:'image/webp',body:await readFile('public/portrait.webp')}));
  }
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.goto('/');
  await page.getByRole('button',{name:'Открыть демо'}).click();
  const draft=page.getByRole('textbox',{name:'Сообщение',exact:true});
  await draft.fill('Мой черновик');
  await page.getByRole('button',{name:'Раньше'}).click();
  await expect(page.getByText(old)).toBeVisible();
  const show=page.getByRole('button',{name:'Увидеть эту сцену'});
  await expect(show).toHaveCount(1);
  const edit=page.getByRole('button',{name:'Уточнить сцену'});
  await page.screenshot({path:'../docs/screenshots/scene-031.png',animations:'disabled'});
  await edit.click();
  const dialog=page.getByRole('dialog',{name:'Уточнить сцену'});
  await expect(dialog.getByText(old)).toBeVisible();
  await dialog.getByLabel('Что изменить или добавить?').fill('В полный рост, в красном платье. На столике чашка кофе.');
  await dialog.screenshot({path:'../docs/screenshots/refine-031.png',animations:'disabled'});
  await dialog.getByText('Отмена').click();
  expect(sent).toHaveLength(0);
  await show.click();
  await expect(page.getByText('Вот мой снимок.')).toBeVisible();
  expect(sent[0]).toMatchObject({scene_from:'past',content:''});
  await expect(draft).toHaveValue('Мой черновик');
  await expect(show).toHaveCount(1);
  await page.getByRole('button',{name:'Сравнить лицо'}).click();
  const faces=page.getByRole('dialog',{name:'Сравнить лицо'});
  await expect(faces.getByText('Первый проход')).toBeVisible();
  await faces.getByText('Попробовать Plus Face').click();
  await expect(page.getByText('Вот мой снимок.')).toHaveCount(2);
  expect(sent[1]).toMatchObject({compare_face:'r1',content:''});
  await page.setViewportSize({width:390,height:780});
  await page.getByRole('button',{name:'Сравнить лицо'}).last().click();
  await expect(faces.getByAltText('Plus Face')).toBeVisible();
  await expect(faces.getByAltText('Plus',{exact:true})).toBeVisible();
  await faces.getByText('Готово').click();
  await edit.click();
  await dialog.getByLabel('Что изменить или добавить?').fill('При свечах');
  expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThan(3);
  await dialog.getByText('Создать фото').click();
  await expect(page.getByText('Вот мой снимок.')).toHaveCount(3);
  expect(sent[2]).toMatchObject({scene_from:'now',content:'При свечах'});
  expect(sent).toHaveLength(3);
  await expect(draft).toHaveValue('Мой черновик');
});

test('character-specific appearance controls load previous portrait settings and preserve adjustments',async ({page})=>{
  const pictures={model:'studio',portrait:'face',crop:{x:40,y:20,side:80}};
  let chat:object={model:'local:chat',pictures};
  await page.route('**/api/v1/state',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    if(!data.character) return route.fulfill({response});
    return route.fulfill({json:{...data,chat,character:{...data.character,portrait_reference_id:'face'}}});
  });
  await page.route('**/api/v1/chat/settings',route=>{
    chat=route.request().postDataJSON();
    return route.fulfill({json:chat});
  });
  await page.route('**/api/v1/lab/images',route=>route.fulfill({json:{
    models:{studio:{display_name:'Кино',profile:'illustrious'}},profiles:{illustrious:{label:'SDXL'}},face_files:[],
  }}));
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.goto('/');
  await page.getByRole('button',{name:'Открыть демо'}).click();
  const open=page.getByRole('button',{name:'Модели чата'});
  const dialog=page.getByRole('dialog',{name:'Модели чата'});
  await open.click();
  await dialog.getByText('Фото персонажа · настроено').click();
  await expect(dialog.getByLabel('Влияние на лицо')).toHaveValue('80');
  await dialog.getByLabel('Закреплённые черты внешности').fill('freckles, brown eyes');
  await dialog.getByLabel('Адаптер для лица').selectOption('plus_face');
  await expect(dialog.getByText(/ip-adapter-plus-face_sdxl/)).toBeVisible();
  await dialog.getByLabel('Влияние на лицо').press('ArrowLeft');
  await dialog.getByLabel('Сила перерисовки').press('ArrowRight');
  await dialog.getByText('Включить Ollama').click();
  await expect(dialog).toHaveCount(0);
  expect(chat).toMatchObject({pictures:{...pictures,features:'freckles, brown eyes',strength:75,denoise:45,adapter:'plus_face'}});
  await open.click();
  await dialog.getByText('Фото персонажа · настроено').click();
  await expect(dialog.getByLabel('Адаптер для лица')).toHaveValue('plus_face');
  await expect(dialog.getByLabel('Закреплённые черты внешности')).toHaveValue('freckles, brown eyes');
});

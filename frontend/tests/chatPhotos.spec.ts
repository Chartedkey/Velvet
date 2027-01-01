import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('request a character picture, disambiguate, cancel, discuss and return to text', async ({page})=>{
  const model='local:chat';
  let config={model};
  const sent:{content:string;picture?:string;discuss?:string}[]=[];
  const messages:object[]=[];
  await page.route('**/api/v1/state', async route=>{
    const response=await route.fetch();
    const data=await response.json();
    return route.fulfill({json:{...data,chat:data.character?config:null,messages}});
  });
  await page.route('**/api/v1/lab/images',route=>route.fulfill({json:{
    models:{studio:{display_name:'Акварель',memory_mode:'conserve',profile:'illustrious',components:{checkpoint:'water.safetensors'}}},
    profiles:{illustrious:{label:'SDXL'}},picks:{favorites:['studio'],last:{}},
    notes:{'Checkpoints/water.safetensors':'Хорошо рисует пейзажи'},
  }}));
  await page.route('**/api/v1/chat/settings',route=>{
    config=route.request().postDataJSON();
    expect(config).toMatchObject({model,pictures:{model:'studio'}});
    return route.fulfill({json:config});
  });
  await page.route('**/api/v1/messages',route=>{
    const body=route.request().postDataJSON();
    if(body.content==='Сейчас опишу') return route.fulfill({json:{intent:'describe'}});
    if(!body.picture && body.content==='Хочу увидеть тебя') return route.fulfill({json:{intent:'ask'}});
    sent.push(body);
    const id=String(sent.length);
    const meta={created_at:new Date().toISOString(),provider:'ollama'};
    messages.push({...meta,id,role:'user',content:body.content});
    messages.push({...meta,id:'r'+id,role:'assistant',content:'Ответ '+id,source:id,
      ...(body.picture==='new'?{generated:true,photo_id:'image'}:{})});
    return route.fulfill({json:{id,kind:'chat',local:true,status:'running',text:''}});
  });
  await page.route('**/api/v1/jobs/*/events',route=>{
    const id=route.request().url().split('/').at(-2);
    return route.fulfill({contentType:'text/event-stream',
      body:'data: '+JSON.stringify({id,kind:'chat',local:true,status:'completed',text:''})+'\n\n'});
  });
  await page.route('**/api/v1/messages/*/photo',async route=>route.fulfill({
    contentType:'image/webp',body:await readFile('public/portrait.webp')}));
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.goto('/');
  await page.getByRole('button',{name:'Открыть демо'}).click();
  const ask=page.getByRole('button',{name:'Попросить фото'});
  await ask.click();
  const modal=page.getByRole('dialog',{name:'Модели чата'});
  await modal.getByLabel('Модель Студии').selectOption('studio');
  await expect(modal.getByRole('button',{name:'Убрать из избранного'})).toHaveAttribute('aria-pressed','true');
  await expect(modal.getByText('Хорошо рисует пейзажи')).toBeVisible();
  await expect(modal.getByText(/Экономия VRAM с RAM/)).toBeVisible();
  await modal.getByText('Включить Ollama').click();
  await page.getByRole('button',{name:'Отмена',exact:true}).click();
  const input=page.getByRole('textbox',{name:'Сообщение',exact:true});
  async function enter(text:string) { await input.fill(text); await input.press('Enter'); }
  await enter('Хочу увидеть тебя');
  await expect(page.getByText('Показать на фото?')).toBeVisible();
  await page.getByText('Только текст',{exact:true}).click();
  await expect(page.getByText('Ответ 1')).toBeVisible();
  expect(sent[0].picture).toBe('text');
  await enter('Сейчас опишу');
  const mode=page.getByText('Следующее сообщение — описание фото');
  await expect(mode).toBeVisible();
  expect(sent).toHaveLength(1);
  await enter('У Сены');
  await expect(page.getByAltText('Фото в чате')).toBeVisible();
  await expect(mode).toHaveCount(0);
  expect(sent[1]).toMatchObject({picture:'new',content:'У Сены'});
  await page.getByText('Обсудить фото').click();
  await enter('Какой цвет?');
  await expect(page.getByText('Ответ 3')).toBeVisible();
  expect(sent[2].discuss).toBe('r2');
  await enter('Спасибо!');
  await expect(page.getByText('Ответ 4')).toBeVisible();
  expect(sent[3].picture).toBeUndefined();
  expect(sent[3].discuss).toBeUndefined();
  await page.setViewportSize({width:390,height:780});
  await ask.click();
  await expect(mode).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button',{name:'Отмена',exact:true}).click();
  await expect(mode).toHaveCount(0);
  expect(sent).toHaveLength(4);
});

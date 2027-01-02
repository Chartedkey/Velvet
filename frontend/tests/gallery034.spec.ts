import { test, expect } from '@playwright/test';

test('installed image workspace and gallery actions', async ({page})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.context().grantPermissions(['clipboard-write','clipboard-read']);
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.route('**/api/v1/state',async route=>{
    const state=await (await route.fetch()).json();
    await route.fulfill({json:{...state,image_workspace:true}});
  });
  const file='illustration.safetensors';
  const binding={profile:'illustrious',components:{checkpoint:file},prompt_style:'auto',defaults:{}};
  const params={positive:'a cup of coffee by the window, evening light',negative:'blur',seed:42,width:832,height:1216,steps:24,cfg:5};
  const recipe={binding,params,idea:'Хочу уютный вечер',scene:'Кофе у окна',memory:'gpu',tiled_vae:false,cpu_encoder:false,bf16:false};
  const number={type:'int',min:0,max:10000,step:1};
  await page.route('**/api/v1/lab',route=>route.fulfill({json:{
    enabled:true,preferences:{},state:'idle',queue:[],owned:{},gpu:{source:'nvml',total:12288,free:10800},
  }}));
  await page.route('**/api/v1/lab/images',route=>route.fulfill({json:{
    models:{preset:{...binding,display_name:'Окно'}},groups:[{directory:'Checkpoints',files:[{name:file,bytes:1024}]}],
    profiles:{illustrious:{label:'SDXL',style:'tags',slots:{checkpoint:'Checkpoints'},defaults:{...params,steps:30}}},
    constraints:{width:number,height:number,steps:number,seed:number,cfg:{...number,type:'float'}},
  }}));
  await page.route('**/api/v1/lab/prompt-history',route=>route.fulfill({json:{enabled:false,prompts:[]}}));
  const created=1798459200;
  const frames=[
    {id:'a',title:params.positive,model:'Тёплый свет',seed:42,search_text:recipe.idea,favorite:true,created},
    {id:'b',model:'Акварель',seed:0,created:created-7200},
    {id:'c',model:'Иллюстрация',seed:317,created:created-86400},
  ].map(f=>({...f,characters:[],bytes:2621440,width:832,height:1216,steps:24,peak_vram:8100,elapsed_ms:12345}));
  let trash:string[]=[];
  const purged:string[]=[];
  let revealed=false;
  await page.route('**/api/v1/gallery?*',route=>{
    const bin=new URL(route.request().url()).searchParams.has('trash');
    return route.fulfill({json:{skipped:0,items:frames.filter(f=>!purged.includes(f.id)&&trash.includes(f.id)===bin)}});
  });
  await page.route('**/api/v1/gallery/a',route=>route.fulfill({json:{recipe}}));
  await page.route('**/api/v1/gallery/a/reveal?*',route=>{revealed=true;return route.fulfill({json:{ok:true}});});
  await page.route('**/api/v1/gallery/batch',route=>{
    const {action,ids}=route.request().postDataJSON();
    if(action==='trash')trash.push(...ids);
    if(action==='restore')trash=trash.filter(id=>!ids.includes(id));
    if(action==='purge')purged.push(...ids);
    return route.fulfill({json:{changed:ids.length,failed:[]}});
  });
  await page.route('**/api/v1/gallery/*/thumbnail?*',route=>route.fulfill({
    path:route.request().url().includes('/b/')?'public/scenes/night.svg':'public/scenes/window.svg',
  }));
  await page.route('**/api/v1/studio/images/a',route=>route.fulfill({path:'public/scenes/window.svg'}));
  await page.goto('/');
  const nav=page.getByRole('navigation');
  await expect(nav.getByRole('button')).toHaveText(['Студия','Галерея','Тестирование ИИ']);
  await expect(page.locator('.studio')).toBeVisible();
  await expect(page.getByRole('button',{name:/Настройки.*обновления/})).toBeVisible();
  const open=()=>nav.getByText('Галерея').click();
  await open();
  const area=page.locator('.local-gallery');
  const button=(name:string)=>area.getByRole('button',{name,exact:true});
  const cards=area.locator('article');
  await expect(cards).toHaveCount(3);
  await expect(button('Демо')).toHaveCount(0);
  await expect(cards.nth(1)).toContainText('Seed 0');
  await expect(cards.first().getByRole('img')).toBeVisible();
  await page.screenshot({path:'../docs/screenshots/gallery-034.png',animations:'disabled'});
  await area.getByLabel('Порядок').selectOption('old');
  await expect(cards.first()).toContainText('317');
  await area.getByLabel('Поиск').fill('уютный');
  await expect(cards).toHaveCount(1);
  await button('Скопировать Seed').click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('42');
  await cards.getByRole('button',{name:/Открыть/}).click();
  const dialog=page.getByRole('dialog',{name:'Просмотр кадра'});
  await expect(dialog).toContainText(recipe.idea);
  await expect(dialog).toContainText('8100 МиБ');
  await page.screenshot({path:'../docs/screenshots/frame-034.png',animations:'disabled'});
  await button('Скопировать промт').click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(params.positive);
  await button('Показать в папке').click();
  await expect.poll(()=>revealed).toBe(true);
  await page.route('**/api/v1/studio/images/a',route=>route.fulfill({path:'public/portrait.webp'}));
  await button('Использовать как референс').click();
  await page.getByRole('button',{name:'Применить референс'}).click();
  await expect(page.locator('.studio').getByLabel(/Влияние референса/)).toHaveValue('45');
  await open();
  await button('Выбрать').click();
  await button('Выбрать все').click();
  page.once('dialog',d=>d.accept());
  await button('В корзину').click();
  await expect(cards).toHaveCount(0);
  await button('Корзина').click();
  await expect(cards).toHaveCount(3);
  await button('Восстановить').first().click();
  await expect(cards).toHaveCount(2);
  page.once('dialog',d=>d.dismiss());
  await button('Удалить навсегда').first().click();
  expect(purged).toHaveLength(0);
  page.once('dialog',d=>d.accept());
  await button('Удалить навсегда').first().click();
  await expect(cards).toHaveCount(1);
  await button('Мои работы').click();
  await expect(cards.first()).toContainText('Тёплый свет');
  await page.setViewportSize({width:390,height:844});
  expect(await area.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThan(3);
  expect(errors).toEqual([]);
});

import { expect, test } from '@playwright/test';

test('local LoRA checks, explicit confirmation, strength, reset and submission',async({page})=>{
  const model='studio.safetensors';
  const names=['lighting.safetensors','style/pastel.safetensors','other.safetensors'];
  const submissions:unknown[]=[];
  await page.route('**/api/v1/lab',route=>route.fulfill({ json:{
    enabled:true, preferences:{keep_alive:900}, state:'idle', queue:[], owned:{}, ram_total:65536,
    ram_free:45000, cpu:7, disk_free:270000, vram_reserve:1024, ram_reserve:8192,
    gpu:{source:'nvml',total:12288,free:10240,name:'GPU · тест'},
  }}));
  await page.route('**/api/v1/lab/images',route=>{
    if (route.request().method()==='POST') {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({status:409,json:{message:'Задание проверено'}});
    }
    const bounds={min:1,max:9999,type:'int',step:1};
    return route.fulfill({json:{
      models:{demo:{profile:'illustrious',components:{checkpoint:model},defaults:{}}},
      groups:[{directory:'Checkpoints',files:[model,'other.safetensors'].map(name=>({name,bytes:1024}))}],
      profiles:{illustrious:{label:'SDXL',style:'tags',slots:{checkpoint:'Checkpoints'},
        defaults:{width:832,height:1216,steps:25,seed:0,negative:''}}},
      constraints:{width:bounds,height:bounds,steps:bounds,seed:bounds},
      loras:{files:names.map(name=>({name,bytes:1048576})),incomplete:false},
    }});
  });
  await page.route('**/api/v1/lab/loras/inspect',route=>{
    const body=route.request().postDataJSON();
    expect(body.model).toBe(model);
    return route.fulfill({json:body.names.map((name:string)=>[
      {status:'match',message:'Семейство совпадает.',bytes:1048576},
      {status:'unknown',message:'Недостаточно данных. Сверьте базовую модель в карточке автора.',bytes:1048576},
      {status:'error',message:'LoRA предназначена для другой архитектуры.'},
    ][names.indexOf(name)])});
  });
  await page.request.post('/api/v1/session');
  await page.request.delete('/api/v1/state');
  await page.goto('/');
  await page.getByRole('button',{name:'Открыть демо'}).click();
  await expect(page.getByRole('heading',{name:'Алиса',exact:true})).toBeVisible();
  await page.getByRole('navigation').getByRole('button',{name:'Тестирование ИИ'}).click();
  const area=page.locator('.lab');
  await area.getByRole('button',{name:'Изображения',exact:true}).click();
  await area.getByPlaceholder('Опишите изображение…').fill('Дом у озера');
  const panel=area.locator('.lora-panel');
  await panel.locator('summary').click();
  const add=panel.getByRole('button',{name:'Добавить LoRA'});
  const submit=area.getByRole('button',{name:'Создать изображение',exact:true});
  await add.click();
  await expect(panel.getByText('Семейство совпадает.')).toBeVisible();
  await panel.getByRole('slider').press('ArrowRight');
  await add.click();
  await expect(submit).toBeDisabled();
  await panel.getByLabel('Я сверил модель',{exact:false}).check();
  await expect(submit).toBeEnabled();
  await panel.screenshot({path:'../docs/screenshots/loras-032.png',animations:'disabled'});
  await add.click();
  await expect(panel.getByText('LoRA предназначена для другой архитектуры.')).toBeVisible();
  await expect(submit).toBeDisabled();
  await panel.getByLabel('Убрать other.safetensors').click();
  await panel.getByRole('checkbox',{name:names[1]}).uncheck();
  await submit.click();
  await expect(area.getByText('Задание проверено')).toBeVisible();
  expect(submissions).toEqual([expect.objectContaining({loras:[{name:names[0],strength:0.85}]})]);
  await area.getByLabel('Checkpoint').selectOption('other.safetensors');
  await expect(panel.getByRole('slider')).toHaveCount(0);
});

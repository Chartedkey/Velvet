import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { capability, type Capabilities, VisionCheck } from './photoModels';
import { request } from './api';

export type Stage='direct'|'vision'|'interpret'|'reply';
type Tune={num_ctx?:number;num_predict?:number;thinking?:'off'|'auto'|'on'};
export type Route = {vision:string;interpret?:string;reply?:string;settings?:Partial<Record<Stage,Tune>>};
export const routeStages=(r:Route):Stage[]=>r.reply===undefined?['direct']:
  r.interpret===undefined?['vision','reply']:['vision','interpret','reply'];
const modelAt=(r:Route,s:Stage)=>s==='direct'?r.vision:r[s];
function limits(r:Route,s:Stage,review=false) {
  const options=r.settings?.[s];
  return {num_ctx:options?.num_ctx??4096,
    num_predict:options?.num_predict??(review&&(s==='direct'||s==='reply')?1536:600),
    thinking:options?.thinking??'off'};
}
export const stageKey=(r:Route,s:Stage,review=false)=>JSON.stringify([modelAt(r,s),limits(r,s,review)]);
export const routeKey=(r:Route,review=false)=>JSON.stringify(routeStages(r).map(s=>stageKey(r,s,review)));
const fits=(t:Tune)=>!!t.num_ctx&&!!t.num_predict&&Number.isInteger(t.num_ctx)&&Number.isInteger(t.num_predict)&&
  t.num_ctx>=2048&&t.num_ctx<=16384&&t.num_predict>=64&&t.num_predict<=4096&&t.num_predict<t.num_ctx;
export function validSettings(r:Route,caps:Capabilities,review:boolean) {
  return routeStages(r).every(s=>{
    const t=limits(r,s,review);
    return fits(t)&&(t.thinking!=='on'||caps[modelAt(r,s)||'']?.thinking);
  });
}
export type Context = Partial<Record<keyof typeof fields,string>>;
export const fields = {
  role:['Роль собеседника','Мой тренер'],user:['Кто я','Твой подопечный'],
  background:['Предыстория','Обещал сегодня сходить на тренировку'],
  situation:['Что происходит на фото','Вместо тренировки я ем пиццу'],
  style:['Манера общения','Дружелюбно, с юмором'],
};
export type Preset = {title:string;routes:Route[];context?:Context;blind:boolean;shared:boolean};
export const presetUrl='/lab/photo-presets';
export const chain=(r:Route)=>[r.vision,r.interpret,r.reply].filter(Boolean).join(' → ');
export const canShare=(routes:Route[])=>routes.length>1&&routes.every(r=>!!r.reply&&stageKey(r,'vision')===stageKey(routes[0],'vision'));

export function RouteFields({routes,set,models,caps,compare,disabled,review}:{
  routes:Route[];set:(v:Route[])=>void;models:string[];caps:Capabilities;compare:boolean;disabled:boolean;review:boolean;
}) {
  function edit(i:number,route:Route) {set(routes.map((item,k)=>k===i?route:item));}
  return <>
    {routes.map((r,i)=>{
      const mode=r.interpret!==undefined?'3':r.reply!==undefined?'2':'1';
      function picker(field:'vision'|'interpret'|'reply',title:string) {
        const value=r[field]||'';
        const stage=mode==='1'?'direct':field;
        const t=limits(r,stage,review);
        function update(patch:Tune,model=value) {
          const settings={...r.settings,[stage]:{...r.settings?.[stage],...patch}};
          edit(i,{...r,[field]:model,settings});
        }
        const thinking=caps[value]?.thinking;
        return <div className="photo-model">
          <label>{title}<select value={value} onChange={e=>{
            const model=e.target.value;
            if(t.thinking==='on'&&!caps[model]?.thinking)update({thinking:'off'},model);
            else edit(i,{...r,[field]:model});
          }}>
          <option value="">Выберите модель</option>
          {value&&!models.includes(value)&&<option disabled value={value}>Недоступна · {value}</option>}
          {models.map(m=><option key={m} value={m} disabled={!caps[m]?.text||(field==='vision'&&!caps[m]?.vision)}>
            {m} · {capability(caps[m])}</option>)}
          </select></label>
          <details className="photo-tune">
            <summary>Параметры · контекст {t.num_ctx} · ответ {t.num_predict}</summary>
            <div className="photo-limits">
              <label>Контекст<input type="number" min={2048} max={16384} value={t.num_ctx||''}
                onChange={e=>update({num_ctx:Number(e.target.value)})}/></label>
              <label>Лимит ответа<input type="number" min={64} max={4096} value={t.num_predict||''}
                onChange={e=>update({num_predict:Number(e.target.value)})}/></label>
            </div>
            <small>Контекст от 2048 до 16384 токенов. Больший контекст требует больше VRAM. Лимит от 64 до 4096 токенов на запрос, включая размышление.</small>
            {thinking?<label>Размышление<select value={t.thinking}
              onChange={e=>update({thinking:e.target.value as Tune['thinking']})}>
              <option value="off">Выкл.</option><option value="auto">Авто · по выбору модели</option><option value="on">Вкл.</option>
            </select></label>:<small>Ollama не подтвердила управление размышлением.</small>}
            <button type="button" className="text-button" onClick={()=>update({num_ctx:4096,num_predict:undefined,thinking:'off'})}>Сбросить параметры этапа</button>
          </details>
          {!fits(t)&&<small role="alert">Проверьте диапазоны. Лимит ответа должен быть меньше контекста.</small>}
          {t.thinking==='on'&&!thinking&&<small role="alert">Сбросьте параметры этапа или выберите модель с управлением размышлением.</small>}
        </div>;
      }
      return <div className="route-row" key={i}>
        <div className="section-title"><strong>{compare?'Вариант '+(i+1):'Как обработать снимок'}</strong>
          {routes.length>2 && <button type="button" className="icon-btn" aria-label={'Убрать вариант '+(i+1)}
            onClick={()=>set(routes.filter((_,k)=>i!==k))}><Trash2 size={16}/></button>}</div>
        <label>Режим обработки фото<select value={mode} onChange={e=>{
          const next=e.target.value;
          const settings=next==='1'||mode==='1'?undefined:{vision:r.settings?.vision,reply:r.settings?.reply};
          edit(i,{vision:r.vision,settings,...(next!=='1'?{reply:r.reply||r.vision}:{}),
            ...(next==='3'?{interpret:r.interpret||r.vision}:{})});
        }}>
          <option value="1">Одна модель · прямой ответ</option>
          <option value="2">Два этапа · зрение и ответ</option>
          <option value="3">Три этапа · зрение, осмысление и ответ</option>
        </select></label>
        {picker('vision',mode==='1'?'Модель со зрением':'Визуальный анализ')}
        {mode==='3'&&picker('interpret','Осмысление ситуации')}
        {mode!=='1'&&picker('reply','Формирование ответа')}
        <small>{mode==='1'?'Модель видит снимок и отвечает напрямую.':
          'Изображение видит первая модель. Остальные получают описание и контекст. При обрыве или слишком длинном описании Velvet один раз запросит краткую версию.'}</small>
      </div>;
    })}
    {compare && routes.length<8 && <button type="button" className="button subtle small"
      onClick={()=>set([...routes,{...routes[routes.length-1]}])}><Plus size={16}/>Добавить вариант</button>}
    {!compare && caps[routes[0].vision]?.vision &&
      <details><summary>Тест модели зрения</summary><VisionCheck key={routes[0].vision} model={routes[0].vision} disabled={disabled}/></details>}
  </>;
}

export function SavedRoutes({items,set,save,load,valid}:{items:Preset[];set:(v:Preset[])=>void;save:Preset;load:(p:Preset)=>void;valid:boolean}) {
  const [title,setTitle]=useState('');
  const [include,setInclude]=useState(false);
  const [note,setNote]=useState('');
  const [pending,setPending]=useState(false);
  async function change(remove?:string) {
    const name=title.trim();
    if(remove?!window.confirm('Удалить конфигурацию «'+remove+'»?'):
      items.some(p=>p.title.toLowerCase()===name.toLowerCase())&&!window.confirm('Заменить конфигурацию «'+name+'»?'))return;
    setPending(true);setNote('');
    try {
      const result=remove?await request<{items:Preset[]}>(presetUrl+'?title='+encodeURIComponent(remove),'DELETE'):
        await request<{items:Preset[]}>(presetUrl,'PUT',{...save,title:name,context:include?save.context:undefined});
      set(result.items);setNote(remove?'Конфигурация удалена.':'Конфигурация сохранена.');
    } catch(e) {setNote((e as Error).message);}
    finally {setPending(false);}
  }
  return <details className="route-row">
    <summary>Конфигурации и сценарии · {items.length}</summary>
    {items.map(item=><div key={item.title} className="section-title">
      <button type="button" className="text-button" disabled={pending} onClick={()=>{
        load(item);setTitle(item.title);setInclude(!!item.context);setNote('Проверьте выбранные модели.');
      }}>{item.title} · {item.routes.length} вар.{item.context?' · с контекстом':''}</button>
      <button type="button" className="icon-btn" aria-label={'Удалить конфигурацию '+item.title}
        disabled={pending} onClick={()=>void change(item.title)}><Trash2 size={16}/></button>
    </div>)}
    <label>Название конфигурации<input maxLength={70} value={title} onChange={e=>setTitle(e.target.value)}/></label>
    {save.context && <label className="check"><input type="checkbox" checked={include}
      onChange={e=>setInclude(e.target.checked)}/>Сохранить дополнительный контекст</label>}
    <small>В Data\photo-presets.json сохраняются настройки без фотографии и переписки.</small>
    <button className="button subtle small" type="button" disabled={pending||!valid||!title.trim()}
      onClick={()=>void change()}>Сохранить конфигурацию</button>
    {note&&<small role="status">{note}</small>}
  </details>;
}

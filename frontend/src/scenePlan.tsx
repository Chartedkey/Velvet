import { useState } from 'react';
import { Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { AppearanceLibrary } from './appearance';
import { request } from './api';

export const labels = {
  subjects: 'Персонажи и объекты', place: 'Место', time: 'Время', weather: 'Погода',
  action: 'Действие', lighting: 'Свет', framing: 'Ракурс и композиция', mood: 'Настроение', clothes: 'Одежда',
};
export type Detail = keyof typeof labels;
export type Details = Partial<Record<Detail,string>>;
export type Plan = {
  initiative:string; card:boolean; details:Details; locked:Detail[];
  cast:{role:string; appearance:string; outfit?:string}[];
};
export const initialPlan:Plan = {initiative:'partner',card:false,details:{},locked:[],cast:[]};
export type Dialogue = {
  history:{message:string;reply:string}[]; message:string; context_count:number;
  candidate?:{scene:string;changes?:Details};
};
export type Project = Dialogue & {
  scene:string; original?:string; plan:Plan; mode:string; art:string; custom_art:string;
};
type Saved = Project & {title:string;id:string;updated:string;include_dialogue:boolean};
type Library = {projects:Saved[]};
const endpoint='/lab/scene-projects';

export function ScenePlan({plan,set,disabled,remember}: {remember:(text:string,name:string)=>void; plan:Plan;set:(value:Plan)=>void;disabled:boolean}) {
  const {cast,locked,details}=plan;
  function edit(index:number,change:Partial<Plan['cast'][number]>) {
    set({...plan,cast:cast.map((c,i)=>i===index?{...c,...change}:c)});
  }
  return <div className="scene-plan" onKeyDown={e=>{
    if (e.key==='Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
  }}>
    <label>Инициатива помощника<select disabled={disabled} value={plan.initiative}
      onChange={e=>set({...plan,initiative:e.target.value})}>
      <option value="careful">Осторожный · сначала спросить</option>
      <option value="partner">Соавтор · предложить варианты</option>
      <option value="free">Свободный художник · придумать целую сцену</option>
    </select></label>
    <label className="check"><input type="checkbox" disabled={disabled} checked={plan.card}
      onChange={e=>set({...plan,card:e.target.checked})}/>Использовать карточку сцены</label>
    {plan.card && <div className="scene-plan">
      <small className="muted">Можно оставить любые поля пустыми. Замок защищает значение в карточке. Проверьте, как модель передала его в тексте.</small>
      {(Object.keys(labels) as Detail[]).map(key=>{
        const fixed=locked.includes(key);
        return <div className="scene-field" key={key}>
          <label>{labels[key]}<input maxLength={240} disabled={disabled||fixed} value={details[key]??''}
            onChange={e=>set({...plan,details:{...details,[key]:e.target.value}})}/></label>
          <button type="button" className="icon-btn" disabled={disabled||(!fixed&&!details[key]?.trim())}
            aria-label={(fixed?'Открепить · ':'Закрепить · ')+labels[key]} aria-pressed={fixed}
            onClick={()=>set({...plan,locked:fixed?locked.filter(k=>k!==key):[...locked,key]})}>
            {fixed?<Lock size={16}/>:<LockOpen size={16}/>}</button>
        </div>;
      })}
    </div>}
    {!plan.card && !!Object.keys(details).length && <small className="muted">Карточка выключена. Её поля и закрепления не участвуют в запросах.</small>}
    {cast.map((character,i)=><div className="scene-person" key={i}>
      <div className="scene-title"><strong>Персонаж {i+1}</strong>
        <button type="button" className="text-button" disabled={disabled} onClick={()=>set({...plan,cast:cast.filter((_,j)=>i!==j)})}>
          Убрать из сцены</button></div>
      <label>Роль или положение в кадре<input value={character.role} maxLength={80}
        placeholder="Например, прохожая слева" disabled={disabled} onChange={e=>edit(i,{role:e.target.value})}/></label>
      <label>Внешность для сцены<textarea rows={2} maxLength={800} value={character.appearance} disabled={disabled}
        onChange={e=>edit(i,{appearance:e.target.value})}/></label>
      <label>Одежда для сцены<textarea rows={2} maxLength={400} value={character.outfit||''} disabled={disabled}
        onChange={e=>edit(i,{outfit:e.target.value||undefined})}/></label>
      {!character.appearance.trim() && <small className="lab-alert">Введите внешность или уберите этого персонажа.</small>}
    </div>)}
    {cast.length<4 && <AppearanceLibrary disabled={disabled} current="" label="Добавить персонажа из библиотеки"
      apply={(appearance,name,outfit)=>{remember(appearance,name);set({...plan,cast:[...cast,{role:'',appearance,...(outfit?{outfit}:{})}]});}}/>}
    {!!cast.length && <small className="muted">До четырёх персонажей. Помощник получит только роль, внешность и одежду в виде текста. Анкеты останутся без изменений.</small>}
  </div>;
}

export function clean(plan:Plan):Plan {
  return {...plan,details:Object.fromEntries(Object.entries(plan.details).filter(([,v])=>v.trim()).map(([k,v])=>[k,v.trim()]))};
}

export function SceneProjects({snapshot,load,disabled,canSave}:{
  snapshot:Project; load:(value:Project)=>void; disabled:boolean; canSave:boolean;
}) {
  const [items,setItems]=useState<Saved[]>([]);
  const [title,setTitle]=useState('');
  const [include,setInclude]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const blocked=disabled||busy;
  async function update(method='GET',id?:string) {
    if (method==='DELETE' && !window.confirm('Удалить проект с диска?')) return;
    if (method==='POST' && id && !window.confirm('Обновить проект «'+title.trim()+'»? Прежняя версия будет заменена.'+
      (include?'':' В новой версии не будет переписки.'))) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      const body=method==='POST'?{...snapshot,id,title:title.trim(),include_dialogue:include,
        ...(!include?{history:[],message:'',context_count:0}:{})}:undefined;
      const data=await request<Library>(endpoint+(method==='DELETE'?'/'+id:''),method,body);
      setItems(data.projects);
      if(method==='POST') {setTitle(title.trim());setInclude(false);setNotice('Проект сохранён.');}
      if(method==='DELETE') setNotice('Проект удалён.');
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);}
  }
  const match=items.find(p=>p.title.toLowerCase()===title.trim().toLowerCase());
  return <details className="scene-projects" onToggle={e=>{if(e.currentTarget.open&&!busy) void update();}}>
    <summary>Проекты сцен</summary>
    <div className="scene-plan">
      <small className="muted">До 50 проектов в Data/scene-projects.json в открытом виде. Включает идею, предложение, стиль, карточку и описания персонажей. Без фото.</small>
      <label>Название проекта<input value={title} disabled={blocked} maxLength={80} onChange={e=>setTitle(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter') e.preventDefault();}}/></label>
      <label className="check"><input type="checkbox" disabled={blocked} checked={include}
        onChange={e=>setInclude(e.target.checked)}/>Сохранить переписку и черновик вопроса · до 20 пар реплик</label>
      <button type="button" className="button subtle small" disabled={blocked||!canSave||!title.trim()}
        onClick={()=>void update('POST',match?.id)}><Plus size={15}/>{match?'Обновить проект':'Сохранить проект'}</button>
      {busy && <small role="status">Работа с проектами…</small>}
      {error && <small role="alert" className="lab-alert">{error}</small>}
      {notice && <small role="status">{notice}</small>}
      {items.map(item=><div className="scene-field" key={item.id}>
        <div><strong>{item.title}</strong>
          <small className="muted">{new Date(item.updated).toLocaleString('ru-RU')} · {item.include_dialogue?'с перепиской':'без переписки'}</small>
          <p>{item.scene.slice(0,160)}</p>
          <button type="button" className="text-button" disabled={blocked} onClick={()=>{
            if (!window.confirm('Открыть «'+item.title+'»? Текущая идея, обсуждение и варианты помощника будут заменены. Выбор моделей сохранится.')) return;
            load(item); setTitle(item.title); setInclude(false); setNotice('Проект открыт.');
          }}>Открыть проект</button></div>
        <button type="button" className="icon-btn" aria-label={'Удалить проект '+item.title}
          disabled={blocked} onClick={()=>void update('DELETE',item.id)}><Trash2 size={16}/></button>
      </div>)}
    </div>
  </details>;
}

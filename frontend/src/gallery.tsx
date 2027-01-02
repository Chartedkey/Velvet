import type { Adapter } from './loras';
import { DiscussPhoto } from './reactions';
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, Columns2, Copy, Download, FolderOpen, FolderInput, Heart, Images, Maximize2, Minimize2, RefreshCw, Shuffle, Trash2, X } from 'lucide-react';
import { API, request, type Character } from './api';
import { PortraitPicker, portraitUrl, type Card } from './looks';
import type { Detail } from './faceDetail';
import './gallery.css';

type Frame = {
  id:string; created:number; imported:boolean; favorite?:boolean; characters?:string[]; stage?:string;
  width?:number; height?:number; steps?:number; bytes?:number; elapsed_ms?:number; peak_vram?:number;
  search_text?:string; title?:string; model?:string; seed?:number; original?:string;
};
type Shelf = { items:Frame[]; skipped:number };
export type Recipe = {
  idea?:string; loras?:Adapter[];
  binding:{profile:string; components:Record<string,string>; prompt_style:string};
  params:Record<string,string|number> & {positive:string; negative?:string; seed:number};
  memory:string; tiled_vae:boolean; cpu_encoder:boolean; bf16:boolean; scene:string;
  reference?:'frame'|'face'; strength?:number; manual:boolean; detail?:Omit<Detail,'scene'|'sceneStrength'|'mode'>;
};
export type Restore = { recipe:Recipe; characters:string[]; variation:boolean } | {referenceId:string};
const url = '/gallery';
const date = (item:Frame) => new Date(item.created*1000);
const label = (item:Frame) => item.title || (item.imported ? 'Из тестов' : 'Кадр') + ' · ' + item.id.slice(0,8);
const source = (item:Frame, tests:boolean) => API+(tests?'/lab':'/studio')+'/images/'+item.id;
const distinct = (values:string[]) => [...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ru'));
export const names = (value:string) => [...new Set(value.split(',').map(s=>s.trim()).filter(Boolean))];
export const validNames = (value:string) => names(value).length<=4 && names(value).every(s=>s.length<=80);

function CopyText({text,label,seed=false}:{text:string;label:string;seed?:boolean}) {
  const [status,setStatus]=useState('');
  async function copy(){
    try {await navigator.clipboard.writeText(text);setStatus('Скопировано');}
    catch {setStatus('Скопируйте вручную');}
  }
  return <button type="button" className="text-button frame-copy" aria-label={'Скопировать '+label}
    title={'Скопировать '+label} onClick={()=>void copy()} onBlur={()=>setStatus('')}>
    {seed && 'Seed '+text} {status==='Скопировано'?<Check size={14}/>:<Copy size={14}/>}
    <span aria-live="polite">{status||(!seed?'Копировать':'')}</span>
  </button>;
}

function Caption({frame}:{frame:Frame}){
  return <>
    <small>{date(frame).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'})}</small>
    <small>
      {frame.width && frame.height ? frame.width+' × '+frame.height : ''}
      {frame.steps ? ' · Шаги '+frame.steps : ''}</small>
    {frame.seed!=null?<CopyText text={String(frame.seed)} label="Seed" seed/>:<small>Seed неизвестен</small>}
  </>;
}

function Picture({frame, tests, thumb=false, trash=false}: {frame:Frame;tests:boolean;thumb?:boolean;trash?:boolean}) {
  const [missing,setMissing]=useState(false);
  return missing ? <span className="missing-frame">Файл недоступен</span> :
    <img alt={label(frame)} loading={thumb?'lazy':'eager'} onError={()=>setMissing(true)}
      src={thumb?API+url+'/'+frame.id+'/thumbnail?tests='+tests+(trash?'&trash=true':''):source(frame,tests)}/>;
}

function Parameters({frame, restore, edit, busy, tests}: {
  tests:boolean;
  frame:Frame; restore:(data:Restore)=>void; edit:(characters:string[])=>void; busy:boolean;
}) {
  const [recipe,setRecipe]=useState<Recipe|null>();
  const [error,setError]=useState('');
  const [tags,setTags]=useState(frame.characters?.join(', ') || '');
  useEffect(()=>{
    const controller=new AbortController();
    void request<{recipe:Recipe|null;technical?:Recipe}>(url+'/'+frame.id+(tests?'?tests=true':''),'GET',undefined,controller.signal)
      .then(data=>setRecipe(data.recipe??data.technical??null)).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[frame.id,tests]);
  const changed=JSON.stringify(names(tags))!==JSON.stringify(frame.characters||[]);
  const p=recipe?.params;
  return <section className="frame-settings">
    <strong>{frame.model || 'Модель неизвестна'}</strong>
    <Caption frame={frame}/>
    {(frame.elapsed_ms!=null || frame.peak_vram!=null) && <small>
      {frame.elapsed_ms!=null && 'До сохранения · '+(frame.elapsed_ms/1000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' с '}
      {frame.peak_vram!=null && ' · Пик VRAM системы '+frame.peak_vram+' МиБ'}</small>}
    {!tests && <button className="button small subtle" disabled={busy} onClick={()=>restore({referenceId:frame.id})}>
      <Images size={15}/>Использовать как референс</button>}
    {error && <p role="alert">{error}</p>}
    {!tests && recipe!==undefined && <DiscussPhoto disabled={busy} source={{
      frame:frame.id,scene:recipe?.scene,positive:recipe?.params.positive,negative:recipe?.params.negative,
      apply:recipe&&!recipe.manual?positive=>restore({
        recipe:{...recipe,params:{...recipe.params,positive}},characters:frame.characters||[],variation:false,
      }):undefined,
    }}/>}
    {recipe===null && <p className="muted">У этого PNG нет сохранённых параметров для повтора.</p>}
    {recipe && p && <>
      {!p.positive && <small>Текст промта не сохранён. Доступны технические параметры.</small>}
      {[['Исходное описание',recipe.idea],[recipe.idea?'Описание сцены':'Исходное описание',recipe.scene!==recipe.idea?recipe.scene:undefined],
        [recipe.manual?'Промт для лица':'Промт',p.positive],['Негативный промт',p.negative]].map(([title,value])=>
        value && <div key={title} className="frame-text"><div><b>{title}</b>
          <CopyText label={title!.toLowerCase()} text={value}/></div><p>{value}</p></div>)}
      <details className="lab-tuning"><summary>Параметры генерации</summary>
        <p>{recipe.manual?'Обработка лица · ':''}{recipe.memory==='gpu'?'Только GPU':'Разрешена RAM'}</p>
        <p>{recipe.binding.profile} · {Object.values(recipe.binding.components).filter(v=>typeof v==='string').join(' · ')}</p>
        <p>Шаги {p.steps} · {p.sampler} · {p.scheduler}{p.cfg!=null && ' · CFG '+p.cfg}
          {p.clip_skip!=null && ' · CLIP '+p.clip_skip}
          {recipe.tiled_vae && ' · VAE по частям'}{recipe.cpu_encoder && ' · Энкодер на CPU'}{recipe.bf16 && ' · BF16'}</p>
        {recipe.loras?.map(item=><p key={item.name}>LoRA · {item.name} × {item.strength}</p>)}
        {recipe.reference && <p>{recipe.reference==='face'?'Лицо':'Референс'} · {recipe.strength} %</p>}
        {recipe.detail && <p>{recipe.detail.prompt} · {recipe.detail.strength} % · Перерисовка {recipe.detail.denoise} % · {recipe.detail.resolution} px</p>}
      </details>
      {p.positive && !tests && <>
      {recipe.reference && <small>Для повтора заново выберите референс{recipe.manual?' и исходную сцену':''}.</small>}
      <div className="actions">
        {[false,true].map(variation=><button type="button" className={'button small '+(variation?'subtle':'primary')}
          key={String(variation)} disabled={busy} onClick={()=>restore({recipe,characters:frame.characters||[],variation})}>
          {variation?<Shuffle size={15}/>:<RefreshCw size={15}/>}{variation?'Вариация':'Повторить в Студии'}</button>)}
      </div>
      <small>Откроется редактор. Для вариации Velvet предложит случайный Seed.</small>
      </>}
    </>}
    {!tests && <><label>Персонажи через запятую<input value={tags} disabled={busy} placeholder="До четырёх имён"
      onChange={e=>setTags(e.target.value)}/></label>
    {!validNames(tags) && <small>До четырёх имён по 80 символов.</small>}
    {changed && <button className="button subtle small" disabled={busy||!validNames(tags)}
      onClick={()=>edit(names(tags))}>Сохранить персонажей</button>}</>}
  </section>;
}

export function LocalGallery({active,refresh,demo, restore, openStudio, attach}: {
  attach?:(file:string)=>void;
  active:Character|null;refresh:()=>Promise<unknown>;demo:ReactNode;restore:(value:Restore)=>void;openStudio:()=>void}) {
  const [tab,setTab]=useState('studio');
  const tests=tab==='tests';
  const trash=tab==='trash';
  const [picking,setPicking]=useState(false);
  const [picked,setPicked]=useState<string[]>([]);
  const [oldest,setOldest]=useState(false);
  function finishPicking() { setPicked([]); setPicking(false); }
  const [shelf,setShelf]=useState<Shelf>();
  const [favorite,setFavorite]=useState(false);
  const [model,setModel]=useState('');
  const [character,setCharacter]=useState('');
  const [day,setDay]=useState('');
  const [search,setSearch]=useState('');
  const [selected,setSelected]=useState('');
  const [pair,setPair]=useState<string[]>([]);
  const [anchor,setAnchor]=useState<Card>();
  const [reviews,setReviews]=useState<Record<string,Record<string,string>>>({});
  const [full,setFull]=useState(false);
  const [busy,setBusy]=useState(false);
  const [issue,setIssue]=useState('');
  const [note,setNote]=useState('');
  const [revision,setRevision]=useState(0);
  const [limit,setLimit]=useState(36);
  const items=shelf?.items || [];
  const models=distinct(items.map(f=>f.model||''));
  const characters=distinct(items.flatMap(f=>f.characters||[]));
  const rows=items.filter(f=>(!favorite||f.favorite) && (!model||f.model===model) &&
    (!character||f.characters?.includes(character)) && (!day||date(f).toLocaleDateString('sv-SE')===day) &&
    [f.search_text||f.title,f.model,f.seed,f.id,...f.characters||[]].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  if(oldest)rows.reverse();
  const total=items.reduce((sum,f)=>sum+(f.bytes||0),0);
  const index=rows.findIndex(f=>f.id===selected);
  const current=items.find(f=>f.id===selected);
  const compare=selected==='compare';
  const preview=compare ? items.filter(f=>pair.includes(f.id)) : current?[current]:[];
  function clear() { finishPicking();setOldest(false);setFavorite(false); setModel(''); setCharacter(''); setDay(''); setSearch(''); setLimit(36); }
  function endSeries() {setAnchor(undefined);setReviews({});}
  function close() { endSeries(); setSelected(''); setFull(false); }
  useEffect(()=>{
    if(tab==='demo') return;
    let active=true;
    setIssue(''); setBusy(true);
    void request<Shelf>(url+'?tests='+tests+(trash?'&trash=true':'')).then(data=>{
      if(!active)return;
      setShelf(data);
      setPair(old=>old.filter(id=>data.items.some(f=>f.id===id)));
      setModel(old=>data.items.some(f=>f.model===old)?old:'');
      setCharacter(old=>data.items.some(f=>f.characters?.includes(old))?old:'');
    }).catch(e=>{if(active)setIssue(e.message);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[tab,tests,trash,revision]);
  async function mutate(item:Frame, method:string, body?:object) {
    if(method==='DELETE' && !window.confirm('Переместить кадр в корзину? Его можно будет восстановить.'+
      (item.imported?' Оригинал в Tests\\Images останется.':'')))return;
    setBusy(true);setIssue('');setNote('');
    try {
      await request(url+(method==='POST'?'/import/':'/')+item.id,method,body);
      if(method==='DELETE'){close();setNote('Кадр перемещён в корзину.');}
      if(method==='POST')setNote('Копия добавлена в Галерею. Оригинал остался в тестах.');
      setRevision(n=>n+1);
    } catch(e) {setIssue((e as Error).message);setBusy(false);}
  }
  async function batch(action:'trash'|'restore'|'purge',ids:string[]) {
    const verb={trash:'Переместить в корзину',restore:'Восстановить',purge:'Удалить навсегда'}[action];
    if(!ids.length || (action!=='restore' && !window.confirm(verb+' · '+ids.length+' кадр(ов)? '+
      (action==='purge'?'PNG и параметры будут удалены без возможности восстановления.':'Кадры можно будет восстановить.'))))return;
    setIssue('');setNote('');setBusy(true);
    try {
      const result=await request<{changed:number;failed:string[]}>(url+'/batch','POST',{action,ids});
      const done={trash:'В корзине',restore:'Восстановлено',purge:'Удалено навсегда'}[action];
      setNote(done+' · '+result.changed+(result.failed.length?' · Не удалось обработать '+result.failed.length+' кадр(ов). Проверьте доступ к файлам.':''));
      finishPicking();setRevision(n=>n+1);
    }catch(e){setIssue((e as Error).message);setBusy(false);}
  }
  async function reveal(frame:Frame){
    setIssue('');setBusy(true);
    try {await request(url+'/'+frame.id+'/reveal?tests='+tests,'POST');}
    catch(e){setIssue((e as Error).message);}
    finally{setBusy(false);}
  }
  function fileActions(ids:string[]){
    return <>
      {trash && <button className="button subtle small" disabled={busy||!ids.length}
        onClick={()=>void batch('restore',ids)}>Восстановить</button>}
      <button className="text-button frame-remove" disabled={busy||!ids.length}
        onClick={()=>void batch(trash?'purge':'trash',ids)}>{trash?'Удалить навсегда':'В корзину'}</button>
    </>;
  }
  async function savePortrait(frame:Frame) {
    if(!active?.persona_id || !active.version || !window.confirm(
      'Сделать кадр основным портретом персонажа «'+active.name+'»? Копия останется в анкете после удаления кадра. Прежний портрет сохранится в референсах. Подтверждаю право использования и возраст 18+ людей на изображении.'))return;
    setIssue('');setNote('');setBusy(true);
    try {
      await request(url+'/'+frame.id+'/portrait?owner='+encodeURIComponent(active.persona_id)+'&version='+active.version+'&consent=true','POST');
      await refresh();
      setNote('Портрет сохранён в анкете · '+active.name);
    } catch(e) {setIssue((e as Error).message);}
    finally {setBusy(false);}
  }
  function heart(f:Frame) {
    return <button className="icon-btn" disabled={busy} aria-label="Избранное кадра" aria-pressed={!!f.favorite}
      onClick={()=>void mutate(f,'PATCH',{favorite:!f.favorite})}><Heart size={18} fill={f.favorite?'currentColor':'none'}/></button>;
  }
  function add(f:Frame) {
    return <button className="button small subtle" disabled={busy||f.imported} onClick={()=>void mutate(f,'POST')}>
      {f.imported?<Check size={16}/>:<FolderInput size={16}/>}{f.imported?'Добавлено':'Добавить в Галерею'}</button>;
  }
  function move(delta:number) {
    if(!compare && rows.length>1) {
      setNote('');
      setSelected(rows[index<0?0:(index+delta+rows.length)%rows.length].id);
    }
  }
  const alert=issue?<div className="lab-alert" role="alert">{issue}</div>:note?<div role="status" className="lab-feedback">{note}</div>:null;
  return <main className="view-scroll local-gallery">
    <header className="view-heading"><h1>Галерея</h1></header>
    <div className="lab-tabs">
      {[['studio','Мои работы'],['tests','Добавить из тестов'],['trash','Корзина'],...(demo?[['demo','Демо']]:[])].map(([id,title])=>
        <button key={id} disabled={busy} aria-pressed={tab===id} onClick={()=>{
          if(tab===id)return;
          clear();setPair([]);setShelf(undefined);setTab(id);setNote('');setIssue('');
        }}>{title}</button>)}
      {tab!=='demo' && <button className="lab-link" aria-label="Обновить Галерею" disabled={busy}
        onClick={()=>{finishPicking();setRevision(n=>n+1);}}><RefreshCw size={17}/></button>}
    </div>
    {tab==='demo'?demo:<>
      {tests && <p className="muted">Выберите кадр из Tests\Images. В Галерее сохранится копия со всеми доступными параметрами.</p>}
      {trash && <p className="muted">Кадры занимают место на диске до окончательного удаления. Восстановление вернёт и параметры.</p>}
      <div className="shelf-filters" onChange={()=>setPicked([])}>
          <label>Поиск<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Промт или Seed"/></label>
          <label>Модель<select value={model} onChange={e=>setModel(e.target.value)}><option value="">Все модели</option>
            {models.map(m=><option key={m}>{m}</option>)}</select></label>
          {!!characters.length && <label>Персонаж<select value={character} onChange={e=>setCharacter(e.target.value)}><option value="">Все персонажи</option>
            {characters.map(c=><option key={c}>{c}</option>)}</select></label>}
        <label>Дата<input type="date" value={day} onChange={e=>setDay(e.target.value)}/></label>
        {!tests && <button className="button subtle small" aria-pressed={favorite} onClick={()=>{setPicked([]);setFavorite(!favorite);}}><Heart size={16}/>Избранное</button>}
        <label>Порядок<select value={oldest?'old':'new'} onChange={e=>setOldest(e.target.value==='old')}>
          <option value="new">Сначала новые</option><option value="old">Сначала старые</option></select></label>
        <button className="text-button" onClick={clear}>Сбросить</button>
      </div>
      {alert}
      {!!shelf?.skipped && <p className="lab-alert">Не удалось прочитать записей · {shelf.skipped}. Проверьте доступ к файлам и параметрам.</p>}
      <div className="section-title shelf-count">
        <small>{busy?'Обновляем…':'Кадры · '+rows.length+' из '+items.length}
          {total>0 && ' · PNG в разделе '+(total/1048576).toLocaleString('ru-RU',{maximumFractionDigits:2})+' МиБ'}</small>
        {!tests && !!items.length && <div className="actions">
          {picking?<><span>Выбрано · {picked.length}</span>
            <button className="text-button" disabled={busy} onClick={()=>setPicked(rows.slice(0,500).map(f=>f.id))}>
              {rows.length>500?'Выбрать первые 500':'Выбрать все'}</button>
            {fileActions(picked)}
            <button className="text-button" disabled={busy} onClick={finishPicking}>Отменить выбор</button>
          </>:<button className="button subtle small" disabled={busy} onClick={()=>{setPair([]);setPicking(true);}}>Выбрать</button>}
        </div>}
        {!!pair.length && <div className="actions">
          <button className="button subtle small" disabled={pair.length!==2} onClick={()=>setSelected('compare')}>
            <Columns2 size={16}/>Сравнить · {pair.length} / 2</button>
          <button className="text-button" onClick={()=>setPair([])}>Снять выбор</button>
        </div>}
      </div>
      {shelf && !rows.length && <div className="empty surface"><Images size={32}/><h2>{items.length?'По этим условиям кадров нет':trash?'Корзина пуста':'Здесь пока нет работ'}</h2>
        {items.length?<button className="text-button" onClick={clear}>Показать все</button>:
          !tests && !trash && <button className="button primary small" onClick={openStudio}>Создать в Студии</button>}</div>}
      <div className="gallery-grid">
        {rows.slice(0,limit).map(f=><article key={f.id} className="surface media-card">
          {picking ? <label className="media-image frame-pick">
            <input type="checkbox" checked={picked.includes(f.id)} aria-label={'Выбрать · '+label(f)}
              disabled={busy || (picked.length>=500&&!picked.includes(f.id))}
              onChange={e=>setPicked(e.target.checked?[...picked,f.id]:picked.filter(id=>id!==f.id))}/>
            <Picture frame={f} tests={tests} trash={trash} thumb/></label> :
          trash ? <div className="media-image"><Picture frame={f} tests={false} trash thumb/></div> :
          <button className="media-image" aria-label={'Открыть · '+label(f)} onClick={()=>setSelected(f.id)}>
            <Picture frame={f} tests={tests} thumb/></button>}
          <div className="media-caption"><div><strong title={f.model}>{f.model||'Модель неизвестна'}</strong>
            <Caption frame={f}/>
            {!!f.characters?.length && <small>{f.characters.join(', ')}</small>}
            {f.stage==='scene' && <small>Исходная сцена</small>}</div>
            {!tests && !trash && !picking && heart(f)}</div>
          {tests?add(f):!picking && <div className="frame-tools">{trash?fileActions([f.id]):<><button className="text-button compare-pick" aria-pressed={pair.includes(f.id)}
            disabled={pair.length===2&&!pair.includes(f.id)}
            onClick={()=>setPair(pair.includes(f.id)?pair.filter(id=>id!==f.id):[...pair,f.id])}>
            {pair.includes(f.id)?<Check size={15}/>:<Columns2 size={15}/>}Для сравнения</button>
            <button className="icon-btn frame-remove" disabled={busy} aria-label={'В корзину · '+label(f)}
              title="В корзину" onClick={()=>void mutate(f,'DELETE')}><Trash2 size={16}/></button>
          </>}</div>}
        </article>)}
      </div>
      {limit<rows.length && <button className="button subtle load-frames" onClick={()=>setLimit(limit+36)}>Показать ещё</button>}
      {!!preview.length && <dialog className={'modal viewer'+(full?' expanded':'')} aria-label={compare?'Сравнение кадров':'Просмотр кадра'}
        ref={el=>{if(el&&!el.open)el.showModal();}} onCancel={e=>{e.preventDefault();close();}}
        onKeyDown={e=>{if(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)return;
          if(e.key==='ArrowRight')move(1);if(e.key==='ArrowLeft')move(-1);}}>
        <header className="section-title"><div className="actions">
          {compare?<strong>Сравнение кадров</strong>:<>
            <button aria-label="Предыдущий кадр" className="icon-btn" disabled={rows.length<2} onClick={()=>move(-1)}><ArrowLeft size={18}/></button>
            {index>=0 && <span>{index+1} / {rows.length}</span>}
            <button aria-label="Следующий кадр" className="icon-btn" disabled={rows.length<2} onClick={()=>move(1)}><ArrowRight size={18}/></button>
          </>}
        </div><div className="actions">
          <button className="icon-btn" aria-label={full?'Свернуть':'На весь экран'} onClick={()=>setFull(!full)}>{full?<Minimize2 size={18}/>:<Maximize2 size={18}/>}</button>
          <button className="icon-btn" aria-label="Закрыть" onClick={close}><X size={20}/></button>
        </div></header>
        {alert}
        {attach && current && !compare && !full && <button className="button subtle small"
          onClick={()=>{close();attach(source(current,tests));}}>Прикрепить в чат · {active?.name}</button>}
        {anchor && current && !full && <section className="series-review">
          {['Узнаю персонажа','Сцена соблюдена'].map(title=>{
            const values=Object.values(reviews).map(item=>item[title]).filter(Boolean);
            return <label key={title}>{title} · {values.filter(v=>v==='yes').length} из {values.length}
              <select aria-label={title} value={reviews[current.id]?.[title]||''} onChange={event=>{
                setReviews({...reviews,[current.id]:{...reviews[current.id],[title]:event.target.value}});
              }}>
                <option value="">Без оценки</option><option value="yes">Да</option><option value="no">Нет</option>
              </select>
            </label>;
          })}
          <div><button className="text-button" onClick={endSeries}>Завершить сравнение</button>
            <small>Оценки хранятся до конца сравнения.</small></div>
        </section>}
        <div className={'viewer-layout'+(compare||anchor?' paired':'')}>
          {anchor && <div className="frame-display">
            <img src={portraitUrl(anchor)} alt={'Основной портрет · '+anchor.name}/>
            <small>Основной портрет · {anchor.name}</small>
          </div>}
          {preview.map(f=><div key={f.id} className="frame-display">
            <Picture frame={f} tests={tests}/>
            <small>{f.model||label(f)}{f.seed!=null?' · Seed '+f.seed:''}</small>
            <div className="actions">
              <a className="button small subtle" download={f.id+'.png'} href={source(f,tests)}><Download size={15}/>Скачать PNG</a>
              {tests?add(f):heart(f)}
              {!demo && <button className="button small subtle" disabled={busy} onClick={()=>void reveal(f)}>
                <FolderOpen size={15}/>Показать в папке</button>}
              {!tests&&!compare&&!anchor&&<button className="icon-btn" disabled={busy} aria-label="Удалить кадр" onClick={()=>void mutate(f,'DELETE')}><Trash2 size={17}/></button>}
              {compare && <button className="text-button" onClick={()=>{setFull(false);setSelected(f.id);}}>Параметры</button>}
              {f.original && !anchor && !compare && items.some(row=>row.id===f.original) &&
                <button className="text-button" onClick={()=>{setPair([f.original!,f.id]);setSelected('compare');}}>Сравнить с исходной сценой</button>}
            </div>
            {!tests && !compare && !anchor && !full && <div className="actions">
              <PortraitPicker label="Сравнить с портретом" disabled={busy} choose={card=>{setNote('');setAnchor(card);}}/>
              {active?.persona_id && <button className="text-button" disabled={busy}
                onClick={()=>void savePortrait(f)}>Сделать основным портретом · {active.name}</button>}
            </div>}
          </div>)}
          {current && !anchor && <Parameters tests={tests} key={current.id} frame={current} busy={busy} restore={restore}
            edit={characters=>void mutate(current,'PATCH',{characters})}/>}
        </div>
      </dialog>}
    </>}
  </main>;
}

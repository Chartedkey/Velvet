import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImagePlus, MessageCircle, RefreshCw, Send, X } from 'lucide-react';
import { API, request } from './api';
import { readPhoto } from './faceDetail';
import { useRun } from './labTools';
import { inspect, type Capabilities } from './photoModels';
import { canShare, chain, fields, presetUrl, RouteFields, SavedRoutes, type Context, type Preset, type Route } from './photoRoutes';
import { PhotoAnswers, stages, type Series } from './photoAnswers';
import './reactions.css';

type Exchange={message:string;reply:string};
type Source={
  frame?:string;scene?:string;positive?:string;negative?:string;preferred?:string|null;
  history?:Exchange[];append?:(item:Exchange)=>void;apply?:(text:string)=>void;
};
type Mode='review'|'reaction'|'compare';
const modes:Record<Mode,string>={review:'С помощником',reaction:'Реакция',compare:'Сравнить реакции'};
const empty={vision:''};
const noop=()=>{};

export function DiscussPhoto({source,disabled,label}:{source:Source;disabled?:boolean;label?:string}) {
  const [opened,set]=useState<Source>();
  return <>
    <button type="button" className="button subtle small" disabled={disabled}
      onClick={()=>set(source)}><MessageCircle size={16}/>{label||'Обсудить изображение'}</button>
    {opened && createPortal(<Conversation source={opened} close={()=>set(undefined)}/>,document.body)}
  </>;
}

function Conversation({source,close}:{source:Source;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [mode,setMode]=useState<Mode>(source.frame?'review':'reaction');
  const [photo,setPhoto]=useState('');
  const [consent,setConsent]=useState(false);
  const [message,setMessage]=useState('');
  const [context,setContext]=useState<Context>({});
  const [history,setHistory]=useState<Exchange[]>([]);
  const [review,setReview]=useState(source.history||[]);
  const [reviewed,setReviewed]=useState(false);
  const [original,setOriginal]=useState(source.positive||'');
  const [revision,setRevision]=useState('');
  const [models,setModels]=useState<string[]>([]);
  const [caps,setCaps]=useState<Capabilities>({});
  const [routes,setRoutes]=useState<Route[]>([empty]);
  const [presets,setPresets]=useState<Preset[]>([]);
  const [blind,setBlind]=useState(true);
  const [shared,setShared]=useState(false);
  const [loading,setLoading]=useState(true);
  const [issue,setIssue]=useState('');
  const [version,setVersion]=useState(0);
  const [sent,setSent]=useState({routes:[empty],message:''});
  const run=useRun<Series>(noop);
  const busy=run.busy||loading;
  const comparing=mode==='compare';
  const helper=mode==='review';
  const log=helper?review:history;
  const valid=routes.every(r=>models.includes(r.vision)&&caps[r.vision]?.vision&&caps[r.vision]?.text&&
    [r.reply,r.interpret].every(m=>m===undefined||(models.includes(m)&&caps[m]?.text))) &&
    new Set(routes.map(chain)).size===routes.length;
  const common=comparing&&shared&&canShare(routes);
  const preview=source.frame?API+'/studio/images/'+source.frame:photo;
  const ready=valid&&preview&&(source.frame||consent);
  const last=run.result;
  const conversation=useRef<HTMLDivElement>(null);
  const alert=issue||run.error;
  const bottom=useRef<HTMLDivElement>(null);
  const [loadKey,reload]=useState(0);

  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    async function load() {
      setLoading(true);setIssue('');
      try {
        const {catalog}=await request<{catalog:{models:{name:string;bytes:number}[]}}>('/engines/ollama/models','POST',undefined,signal);
        const names=catalog.models.filter(m=>m.bytes>0).map(m=>m.name);
        const capabilities=await inspect(names,signal);
        if(signal.aborted)return;
        setModels(names);setCaps(capabilities);
        const available=names.filter(name=>capabilities[name]?.vision&&capabilities[name]?.text);
        const preferred=source.preferred;
        if(!available.length)setIssue('Ollama не подтвердила зрение ни у одной локальной модели. Проверьте сборку и компонент mmproj.');
        else if(!loadKey) {
          const vision=preferred&&available.includes(preferred)?preferred:available[0];
          const reply=preferred&&names.includes(preferred)&&capabilities[preferred]?.text&&preferred!==vision?preferred:undefined;
          setRoutes([{vision,reply}]);
        }
        const data=await request<{items:Preset[]}>(presetUrl,'GET',undefined,signal);
        if(!signal.aborted)setPresets(data.items);
      } catch(e) {if(!signal.aborted)setIssue((e as Error).message);}
      finally {if(!signal.aborted)setLoading(false);}
    }
    void load();
    return ()=>controller.abort();
  },[source,loadKey]);
  useEffect(()=>{
    if(last?.status==='completed')bottom.current?.scrollIntoView({block:'start'});
  },[last?.status]);
  useEffect(()=>{
    const el=conversation.current;
    if(el)el.scrollTop=el.scrollHeight;
  },[log,mode]);
  useEffect(()=>{
    if(alert)dialog.current?.querySelector('[role=alert]')?.scrollIntoView({block:'center'});
  },[alert]);

  function change(next:Mode,nextRoutes?:Route[]) {
    run.clear(); setRevision('');
    const first=routes[0];
    const other=models.find(name=>name!==first.vision&&caps[name]?.text&&caps[name]?.vision);
    setRoutes(nextRoutes??(next==='compare'?[first,other?{vision:other}:{vision:first.vision,reply:first.vision}]:[first]));
    setMode(next);
  }
  async function pick(file:File) {
    setIssue('');setLoading(true);
    try {
      const input=await readPhoto(file,16000000);
      setPhoto(input.url);setHistory([]);setReview([]);setReviewed(false);setConsent(false);run.clear();setRevision('');setOriginal('');
    } catch {setIssue('Выберите PNG, JPEG или WebP до 8 МиБ и 16 Мп.');}
    finally {setLoading(false);}
  }
  function submit(again=false) {
    const question=again?log[log.length-1].message:message.trim()||(helper?'Сравни результат с задумкой. Что можно улучшить?':'Как тебе фотография?');
    const previous=again?log.slice(0,-1):log;
    const data=source.frame?{frame:source.frame}:{data:photo.split(',')[1]};
    const details=helper?{scene:source.scene,positive:revision||original,negative:source.negative}:{context};
    setSent({routes,message:question}); setIssue('');
    void run.start('/lab/reactions',{mode,routes,consent:true,blind:comparing&&blind,shared:common,
      ...data,...details,message:question,previous:comparing?[]:previous.slice(-2).map(p=>({...p,reply:p.reply.slice(0,2400)}))},result=>{
      const answer=result.answers![0];
      setVersion(n=>n+1);
      if(comparing)return;
      const item={message:question,reply:answer.text};
      if(helper){
        source.append?.(item);setReviewed(true);
        setReview([...previous,item].slice(-20));
        setRevision(answer.positive||'');
      }else setHistory([...previous,item].slice(-20));
      setMessage('');
    });
  }
  const activeStage=last?.stage&&stages[last.stage];
  return <dialog ref={dialog} className="surface photo-dialog" aria-label="Обсудить изображение"
    onCancel={e=>{e.preventDefault();if(!run.busy)close();}} onKeyDown={e=>e.stopPropagation()}>
    <header><div className="section-title"><h2><MessageCircle size={19}/>Обсудить изображение</h2>
      <button type="button" className="icon-btn" aria-label="Закрыть обсуждение" disabled={run.busy} onClick={close}><X size={20}/></button></div>
    <div className="lab-tabs">
      {(Object.keys(modes) as Mode[]).map(id=><button type="button" key={id} disabled={busy}
        aria-pressed={mode===id} onClick={()=>{if(mode!==id)change(id);}}>{modes[id]}</button>)}
    </div></header>
    <div className="photo-layout">
      <aside>
        {preview?<img src={preview} alt="Снимок для обсуждения"/>:<div className="photo-empty"><ImagePlus size={36}/>Выберите фотографию</div>}
        {!source.frame&&<>
          <label>Фотография с компьютера<input disabled={busy} type="file" accept="image/png,image/jpeg,image/webp"
            onChange={e=>{const f=e.target.files?.[0];if(f)void pick(f);e.target.value='';}}/></label>
          <label className="check"><input type="checkbox" disabled={busy} checked={consent} onChange={e=>setConsent(e.target.checked)}/>
            У меня есть право на использование снимка</label>
        </>}
        <small>Фото обрабатывается локально после отправки. Переписка остаётся вне памяти персонажа.</small>
        {helper&&<details open={!!source.scene}>
          <summary>Замысел и исходный промт</summary>
          <p>{source.scene||'Описание сцены отсутствует.'}</p><p>{original||'Промт не сохранён.'}</p>
          {source.negative&&<p>Исключить · {source.negative}</p>}
        </details>}
      </aside>
      <div className="photo-controls">
        <div className="section-title"><strong>{comparing?'Сравнение на одном снимке':helper?'Разбор результата':'Собеседник'}</strong>
          <button type="button" className="text-button" disabled={busy} onClick={()=>reload(v=>v+1)}><RefreshCw size={14}/> Обновить модели</button></div>
        {loading&&<small>Проверяем файлы и возможности моделей…</small>}
        {alert&&<div role="alert" className="lab-alert">{alert}</div>}
        <fieldset disabled={busy}>
          <SavedRoutes items={presets} set={setPresets} valid={valid}
            save={{title:'',routes,blind:comparing&&blind,shared:common,context:helper?undefined:context}}
            load={item=>{
              change(item.routes.length>1?'compare':helper&&!item.context?'review':'reaction',item.routes);
              setShared(item.shared);setBlind(item.blind);if(item.context)setContext(item.context);
            }}/>
          <RouteFields routes={routes} set={setRoutes} models={models} caps={caps} compare={comparing} disabled={busy}/>
          {comparing&&<>
            {!valid&&<small>Выберите разные доступные связки. Можно сравнить прямой ответ и несколько этапов одной модели.</small>}
            <label className="check"><input type="checkbox" checked={blind} onChange={e=>setBlind(e.target.checked)}/>Слепое сравнение</label>
            <label className="check"><input type="checkbox" disabled={!canShare(routes)} checked={common} onChange={e=>setShared(e.target.checked)}/>Одно описание для всех</label>
            <small>{common?'Время общего анализа учитывается отдельно.':'Каждая связка проходит весь цикл. Для общего описания выберите два или три этапа с одной моделью зрения во всех вариантах.'}</small>
          </>}
          {!helper&&<details className="route-row"><summary>Дополнительный контекст · необязательно</summary>
            {(Object.keys(fields) as (keyof Context)[]).map(key=><label key={key}>{fields[key][0]}
              <textarea rows={2} maxLength={600} placeholder={fields[key][1]} value={context[key]||''}
                onChange={e=>setContext({...context,[key]:e.target.value})}/></label>)}
          </details>}
        </fieldset>
      </div>
    </div>
    <div ref={bottom} className="photo-results">
      {!comparing&&log.length>0&&<div role="log" className="scene-log" ref={conversation}>
        {log.map((pair,i)=><div key={i}><div className="lab-turn user">{pair.message}</div>
          <div className="lab-turn"><b>{helper?'Помощник':'Собеседник'}</b>{pair.reply}</div></div>)}
      </div>}
      {last?.answers&&<PhotoAnswers key={version} result={last} routes={sent.routes} repeat={(route,text)=>{
        change('reaction',[route]);setHistory([{message:sent.message,reply:text}]);setMessage('');
      }}/>}
      {helper&&revision&&<div className="route-row">
        <label>Предложенный промт<textarea rows={4} maxLength={4096} disabled={busy}
          value={revision} onChange={e=>setRevision(e.target.value)}/></label>
        <div className="actions">
          {source.apply&&<button className="button primary small" type="button" disabled={busy||!revision.trim()} onClick={()=>{
            source.apply?.(revision.trim());close();
          }}>Применить в Студии</button>}
          <button className="text-button" type="button" disabled={busy} onClick={()=>void navigator.clipboard.writeText(revision).catch(()=>setIssue('Выделите и скопируйте промт вручную.'))}>Скопировать промт</button>
          <button className="text-button" type="button" disabled={busy} onClick={()=>setRevision('')}>Отклонить правку</button>
        </div>
      </div>}
      {run.busy?<div className="section-title"><span role="status">{run.cancelling?'Останавливаем…':activeStage?
        (last?.blind?'Обработка':activeStage)+' · '+last?.index+' / '+last?.count:'Подготовка моделей…'}</span>
        <button className="button subtle" disabled={!run.active||run.cancelling} type="button" onClick={()=>void run.cancel()}>Остановить</button></div>:
        <>
          <label>{comparing?'Общее сообщение':'Ваше сообщение'}<textarea rows={2} value={message} maxLength={600}
            placeholder={helper?'Удалось ли сохранить задумку?':'Как тебе фотография?'} onChange={e=>setMessage(e.target.value)}/></label>
          <small>{comparing?'Каждый вариант получает одинаковое сообщение без предыдущих реплик.':'На каждом шаге передаём фото и до двух последних пар реплик.'}</small>
          <div className="actions">
            <button type="button" className="button primary" disabled={!ready||busy} onClick={()=>submit()}><Send size={16}/>
              {comparing?'Начать сравнение':log.length?'Продолжить обсуждение':'Отправить изображение'}</button>
            {!comparing&&(!helper||reviewed)&&!!log.length&&<button type="button" disabled={!ready||busy} className="text-button"
              onClick={()=>submit(true)}>Повторить ответ</button>}
            {!helper&&!comparing&&!!history.length&&<button type="button" disabled={busy} className="text-button"
              onClick={()=>{setHistory([]);setMessage('');run.clear();}}>Начать заново</button>}
          </div>
        </>}
      {last?.status==='cancelled'&&<small role="status">Обработка остановлена.</small>}
    </div>
  </dialog>;
}

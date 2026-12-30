import { useState } from 'react';
import { Eye, Play, RefreshCw, Square, Star } from 'lucide-react';
import { request } from './api';
import { type Run, useRun } from './labTools';
import { ModelNote } from './modelNote';

type Answer = { name:string; text:string; metrics:{
  warm?:boolean; ttft_ms?:number; load_ms?:number; total_ms?:number; tokens_s?:number;
  gpu_mib?:number; ram_mib?:number; peak_vram?:number; peak_ram?:number; limited?:boolean;
} };
type Series = Run & {blind:boolean; answers?:Answer[]; index?:number; count?:number};
const memory = (n?:number) => n==null ? '—' : (n/1024).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ГиБ';
const ms = (n?:number) => n==null ? '—' : n.toLocaleString('ru-RU')+' мс';

function Measurements({metrics:m}:{metrics:Answer['metrics']}) {
  return <dl className="lab-details">
    <dt>Загрузка {m.warm?'· уже в памяти':''}</dt><dd>{ms(m.load_ms)}</dd>
    <dt>Первый токен</dt><dd>{ms(m.ttft_ms)}</dd>
    <dt>Токенов в секунду</dt><dd>{m.tokens_s?.toLocaleString('ru-RU')??'—'}</dd>
    <dt>Всего с выгрузкой</dt><dd>{ms(m.total_ms)}</dd>
    <dt>Модель на GPU</dt><dd>{memory(m.gpu_mib)}</dd>
    <dt>В RAM · оценка</dt><dd>{memory(m.ram_mib)}</dd>
    <dt>Пик VRAM</dt><dd>{memory(m.peak_vram)}</dd>
    <dt>Пик RAM</dt><dd>{memory(m.peak_ram)}</dd>
  </dl>;
}

export function Comparison({visible,blocked,refresh,notes,saved,notesError}:{
  visible:boolean; blocked:boolean; refresh:()=>void; notes:Record<string,string>;
  saved:(data:Record<string,string>)=>void; notesError:string;
}) {
  const [models,setModels] = useState<string[]>([]);
  const [selected,setSelected] = useState<string[]>([]);
  const [loading,setLoading] = useState(false);
  const [issue,setIssue] = useState('');
  const [question,setQuestion] = useState('');
  const [system,setSystem] = useState('');
  const [blind,setBlind] = useState(true);
  const [revealed,setRevealed] = useState(false);
  const [ratings,setRatings] = useState<Record<number,number>>({});
  const [submitted,setSubmitted] = useState('');
  const run = useRun<Series>(refresh);
  if (!visible) return null;
  const result = run.result;
  const answers = result?.answers??[];
  const hidden = result?.blind && !revealed;
  const busy = loading || run.busy;
  async function load() {
    setIssue(''); setLoading(true);
    try {
      const {catalog} = await request<{catalog:{models:{name:string;bytes:number|null}[]}}>('/engines/ollama/models','POST');
      const available = catalog.models.filter(m=>m.bytes).map(m=>m.name);
      setModels(available); setSelected(selected.filter(n=>available.includes(n)));
      if (available.length<2) setIssue('Для сравнения нужны хотя бы две локальные модели с известным размером.');
    } catch (e) {setIssue((e as Error).message);}
    finally {setLoading(false);}
  }
  function start() {
    if (answers.length && !window.confirm('Заменить прошлые ответы и оценки новой серией?')) return;
    setRevealed(false); setRatings({}); setSubmitted(question.trim());
    void run.start('/lab/compare',{models:selected, question:question.trim(), system, blind});
  }
  return <div className="comparison">
    <section className="surface lab-options">
      <div className="section-title"><h2>Сравнение моделей</h2>
        <button className="button subtle small" disabled={busy || blocked} onClick={()=>void load()}>
          <RefreshCw size={15}/>{loading?'Поиск…':models.length?'Обновить модели':'Показать модели'}</button></div>
      <small className="muted">Выберите от двух до четырёх моделей. Каждая отвечает отдельно и выгружается перед следующей.
        Контекст 4096 · ответ до 512 токенов · температура 0,7 · Seed 42.</small>
      {models.map(name=><label className="check" key={name}>
        <input type="checkbox" checked={selected.includes(name)} disabled={busy || (selected.length>=4 && !selected.includes(name))}
          onChange={e=>setSelected(e.target.checked?[...selected,name]:selected.filter(n=>n!==name))}/>{name}</label>)}
      {issue && <small role="alert">{issue}</small>}
      <details><summary>Общая системная инструкция</summary>
        <textarea disabled={busy} rows={3} maxLength={4096} aria-label="Общая системная инструкция"
          value={system} onChange={e=>setSystem(e.target.value)}/></details>
      <label>Вопрос для всех моделей<textarea rows={3} maxLength={8192} disabled={busy} value={question}
        placeholder="Например, опиши одну и ту же улицу глазами двух разных персонажей." onChange={e=>setQuestion(e.target.value)}/></label>
      <label className="check"><input type="checkbox" checked={blind} disabled={busy} onChange={e=>setBlind(e.target.checked)}/>
        Слепое сравнение · перемешать ответы и скрыть названия и замеры</label>
      <small className="muted">Ответы и оценки остаются в текущей сессии. Пики памяти измеряются по всей системе. Время до первого токена включает подготовку.</small>
      {run.busy ? <button className="button subtle" disabled={!run.active || run.cancelling} onClick={()=>void run.cancel()}>
        <Square size={15}/>Остановить сравнение · {result?.index??0} / {selected.length}</button>
        : <button className="button primary" disabled={busy || blocked || selected.length<2 || !question.trim()} onClick={start}>
          <Play size={15}/>Сравнить ответы</button>}
      {run.error && <p className="lab-alert" role="alert">{run.error}</p>}
      {result?.status==='cancelled' && <p role="status">Сравнение остановлено.</p>}
    </section>
    {!!answers.length && <>
      <div className="reference-actions"><strong>{submitted}</strong>
        {hidden && !busy && <button className="button subtle small" onClick={()=>setRevealed(true)}><Eye size={16}/>Раскрыть модели</button>}
        {!busy && <button className="text-button" onClick={()=>{run.clear();setRatings({});setSubmitted('');}}>Убрать ответы</button>}
      </div>
      <div className="comparison-grid">
        {answers.map((answer,i)=><article className="surface lab-options" key={i}>
          <strong>Ответ {'ABCD'[i]}{!hidden && ' · '+answer.name}</strong>
          <p>{answer.text}</p>
          {answer.metrics.limited && <small>Достигнут лимит ответа.</small>}
          <div className="reference-actions" role="group" aria-label={'Оценка ответа '+'ABCD'[i]}>
            {[1,2,3,4,5].map(n=><button className="icon-btn" key={n} aria-label={n+' из 5'} aria-pressed={ratings[i]===n}
              onClick={()=>setRatings({...ratings,[i]:ratings[i]===n?0:n})}>
              <Star size={18} fill={ratings[i]>=n?'currentColor':'none'}/></button>)}</div>
          {!hidden && <><Measurements metrics={answer.metrics}/>
            {notesError ? <small role="alert">{notesError}</small>
              : <ModelNote ollama file={answer.name} text={notes[answer.name]??''} saved={saved}/>}</>}
        </article>)}
      </div>
    </>}
  </div>;
}

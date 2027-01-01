import { useState } from 'react';
import { Eye } from 'lucide-react';
import { ModelMemory, type Placement, type Run } from './labTools';
import { chain, type Stage, type Route } from './photoRoutes';

export const stages:Record<string,string>={vision:'Визуальный анализ',interpret:'Осмысление',reply:'Ответ',direct:'Прямой ответ'};
type Attempt={tokens?:number|null; chars:number; issue?:'characters'|'limit'|'empty'|null};
type Step=Placement & {brief_attempts?:Attempt[];partial?:boolean;stage:Stage;num_ctx?:number;num_predict?:number;think?:boolean;memory_rechecks?:number;reused?:boolean;warm:boolean;total_ms:number;ttft_ms:number;load_ms:number;switch_ms?:number;release_ms?:number;peak_vram:number;peak_ram:number;limited?:boolean};
type Answer={text_only?:boolean;route:number;text:string;positive?:string;steps:Step[];observation:string;summary:string;total_ms:number};
export type Series=Run & {answers?:Answer[];shared_metrics?:Step;index?:number;count?:number;stage?:Stage;blind?:boolean;route?:number;model?:string;
  progress?:{route:number;stage:Stage;text:string;metrics:Step}[]};
const sec=(value:number)=>(value/1000).toLocaleString('ru-RU',{maximumFractionDigits:2})+' с';
const gib=(value:number)=>(value/1024).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ГиБ';

const issues={characters:'больше 4000 символов',limit:'достигнут лимит токенов',empty:'нет видимого текста'};

export function DescriptionStats({step}:{step?:Step}) {
  if (!step?.brief_attempts?.length) return null;
  return <>{step.brief_attempts.map((a,i)=><small key={i}>
    {i?'Запрос краткой версии':'Описание'} · {a.tokens??'—'} ток. · {a.chars} симв.
    {a.issue&&' · '+issues[a.issue]}
  </small>)}</>;
}

function DescriptionNotice({step}:{step:Step}) {
  if (!step.brief_attempts || step.brief_attempts.length<2) return null;
  return <small className={step.partial?'model-warning':'muted'}>
    {stages[step.stage]} · {step.partial?'Описание неполное. Использованы только законченные предложения.':'Получена краткая версия.'}
  </small>;
}

function Metrics({step:m}:{step:Step}) {
  return <div className="photo-stats"><strong>{stages[m.stage]} · {sec(m.total_ms)}</strong>
    <DescriptionStats step={m}/>
    {m.reused&&<small>Взято из предыдущей попытки вместе с её замерами</small>}
    {m.num_ctx&&<small>Контекст {m.num_ctx} · лимит {m.num_predict} · размышление {m.think==null?'авто':m.think?'вкл.':'выкл.'}</small>}
    {!!m.memory_rechecks&&<small>Повторные замеры VRAM · {m.memory_rechecks}</small>}
    <small>{m.warm?'Уже в памяти':'Загрузка '+sec(m.load_ms)} · Первый токен {sec(m.ttft_ms)}
      {m.release_ms!=null && ' · Выгрузка '+sec(m.release_ms)}</small>
    {m.switch_ms!=null&&<small>Смена модели с выгрузкой и загрузкой · {sec(m.switch_ms)}</small>}
    <ModelMemory metrics={m}/>
    <small>Пик VRAM {gib(m.peak_vram)} · RAM {gib(m.peak_ram)}</small></div>;
}

function Scores() {
  return <details>
    <summary>Оценки и заметки</summary>
    {['Точность деталей','Понимание контекста','Естественность','Юмор и эмоции','Соблюдение роли'].map(key=>
      <label key={key} className="photo-score">{key}<select defaultValue="">
        <option value="">—</option>{[1,2,3,4,5].map(n=><option key={n}>{n}</option>)}
      </select></label>)}
    <label>Моя заметка<textarea rows={2} maxLength={1000}/></label>
    <small>Оценки от 1 до 5 и заметки действуют до следующего запуска или закрытия окна.</small>
  </details>;
}

export function PhotoAnswers({result,routes,repeat}:{result:Series;routes:Route[];repeat:(route:Route,text:string,observation:string)=>void}) {
  const [revealed,reveal]=useState(false);
  const [winner,choose]=useState<number>();
  const blind=result.blind&&!revealed;
  const answers=result.answers||[];
  const comparing=answers.length>1;
  return <section className="comparison">
    {blind && <div className="section-title"><strong>Слепое сравнение</strong>
      <button className="button subtle small" type="button" onClick={()=>reveal(true)}><Eye size={16}/>Показать модели</button></div>}
    {!blind && result.shared_metrics && <DescriptionNotice step={result.shared_metrics}/>}
    {!blind && result.shared_metrics && <details><summary>Общий анализ · {sec(result.shared_metrics.total_ms)} · отдельно от ответов</summary>
      <Metrics step={result.shared_metrics}/><p>{answers[0].observation}</p></details>}
    <div className="comparison-grid">
      {answers.map((answer,i)=>{
        const steps=answer.steps;
        const route=routes[answer.route];
        const first=steps.slice(0,-1).reduce((sum,m)=>sum+m.total_ms,0)+steps[steps.length-1].ttft_ms;
        return <article className="route-row" key={i}>
          {comparing&&<strong>Ответ {i+1}{winner===i?' · Мой выбор':''}</strong>}
          {!blind&&<small>{answer.text_only?'Без фото · '+(route.reply||route.vision):chain(route)}</small>}
          {comparing&&<p>{answer.text}</p>}
          {steps.some(s=>s.limited)&&<small className="model-warning">Достигнут лимит ответа.</small>}
          {!blind && <>
            {steps.map(m=><DescriptionNotice key={m.stage} step={m}/>)}
            {answer.observation&&!result.shared_metrics&&<details><summary>Что увидела нейросеть</summary><p>{answer.observation}</p></details>}
            {answer.summary&&<details><summary>Сводка ситуации</summary><p>{answer.summary}</p></details>}
            <details><summary>{result.shared_metrics?'После описания':'Весь цикл'} · {sec(answer.total_ms)}</summary>
              {steps.some(s=>s.reused)&&<small>Сумма успешных этапов за все попытки. Паузы и неудачные запросы исключены.</small>}
              <small>До первого токена ответа {sec(first)}. Пики памяти по всей системе.</small>
              {steps.map(m=><Metrics key={m.stage} step={m}/>)}
            </details>
          </>}
          {comparing&&<>
            <Scores/>
            <button type="button" className="button small subtle" aria-pressed={winner===i}
              onClick={()=>{choose(i);reveal(true);}}>Выбрать ответ {i+1}</button>
            {!blind&&<button type="button" className="text-button" onClick={()=>repeat(route,answer.text,answer.observation)}>Продолжить с этой связкой</button>}
          </>}
        </article>;
      })}
    </div>
  </section>;
}

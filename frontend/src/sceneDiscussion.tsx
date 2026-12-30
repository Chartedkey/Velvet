import { useEffect, useRef, useState } from 'react';
import { labels, type Detail, type Details, type Dialogue } from './scenePlan';
import { Check, Send } from 'lucide-react';

type Exchange = {message: string; reply: string};
export type Proposal = {reply: string; scene: string; changes?:Details};
type Request = {message: string; previous: Exchange[]};
export type Ask = (scene: string, discussion: Request, receive: (result: Proposal) => void) => void;

export function useDiscussion(scene: string, setScene: (value: string, changes:Details) => void, settings: string, together=false) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<Exchange[]>([]);
  const [context, setContext] = useState<{source: string; pairs: Exchange[]}>();
  const [message, setMessage] = useState('');
  const [candidate, setCandidate] = useState<{scene: string; source: string; changes?:Details}>();
  const source = JSON.stringify([settings, scene]);
  const stale = !!candidate && candidate.source !== source;

  const context_count=context?.source===source?context.pairs.length:0;
  const snapshot:Dialogue={history,message,context_count,
    candidate:candidate?{scene:candidate.scene,changes:candidate.changes}:undefined};
  function load(value:Dialogue,sceneText:string,options:string) {
    const source=JSON.stringify([options,sceneText]);
    setHistory(value.history);
    setMessage(value.message);
    setCandidate(value.candidate?{...value.candidate,source}:undefined);
    setContext(value.context_count?{source,pairs:value.history.slice(-value.context_count)}:undefined);
  }

  function send(ask: Ask, action = '', continuation=false) {
    const current = (candidate?.scene ?? scene).trim();
    const question = action || message.trim() || (together ? 'Помоги развить эту идею в соответствии с выбранным уровнем инициативы.' :
      'Что можно уточнить или улучшить в этой сцене?');
    const previous = context?.source === source ? context.pairs : [];
    const idea = together && !scene.trim() ? question : scene;
    ask(current || idea, {message: question, previous}, result => {
      const source = JSON.stringify([settings,idea]);
      const exchange = {message: question, reply: result.reply};
      setHistory([...history, exchange].slice(-20));
      setContext({source, pairs: [...previous, exchange].slice(-2)});
      setMessage('');
      if (!continuation) {
        const changes = {...candidate?.changes,...result.changes};
        setCandidate(result.scene.trim() === idea.trim() && !Object.keys(changes).length ?
          undefined : {scene:result.scene,source,changes});
      }
    });
  }
  function accept() {
    if (!candidate || stale) return;
    if (context) setContext({...context, source: JSON.stringify([settings, candidate.scene.trim()])});
    setScene(candidate.scene.trim(),candidate.changes??{});
    setCandidate(undefined);
  }
  function reject() {
    // Drop the entire chain of refinements to the rejected proposal.
    setCandidate(undefined);
    setContext(undefined);
  }
  function reset() {
    setContext(undefined);
    setCandidate(undefined);
    setHistory([]);
    setMessage('');
  }
  function appendPhoto(item:Exchange) {
    setOpen(true);
    setHistory(old=>[...old,item].slice(-20));
    setContext(old=>({source,pairs:[...(old?.source===source?old.pairs:[]),item].slice(-2)}));
  }
  return {open, setOpen, together, snapshot, appendPhoto, load, canContinue: context?.source === source, history, message, setMessage, candidate, setCandidate, send, accept, reject, stale, reset};
}

export function SceneDiscussion({dialog: d, ask, disabled, available,clearUndo}: {
  clearUndo:()=>void;
  dialog: ReturnType<typeof useDiscussion>; ask: Ask; disabled: boolean; available: boolean;
}) {
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [d.history]);
  const candidate = d.candidate;
  const canAct = available && !disabled && !d.stale && (!candidate || (!!candidate.scene.trim() && candidate.scene.length <= 4096));
  const canSend=canAct && (!d.history.length || !!d.message.trim());
  return <section className="scene-discussion" aria-label="Обсуждение сцены">
    <div className="scene-title"><strong>{d.together?'Создаём вместе':'Обсуждение сцены'}</strong>
      {!!d.history.length && <button type="button" className="text-button" disabled={disabled} onClick={() => {
        if (window.confirm('Очистить реплики и предложение? Принятое описание и варианты промта сохранятся.')) {d.reset();clearUndo();}
      }}>Новый диалог</button>}
    </div>
    <small className="muted">Ollama получит описание и до двух последних пар реплик. Чат персонажа останется без изменений.</small>
    {!!d.history.length && <div ref={log} className="scene-log" role="log" aria-label="Реплики о сцене" tabIndex={0}>
      {d.history.map(({message, reply}, i) => <div key={i}>
        <div className="lab-turn user"><b>Вы</b>{message}</div>
        <div className="lab-turn"><b>Помощник</b>{reply}
          {reply.length>=2400 && <small className="lab-alert">Достигнут предел длины реплики. Можно запросить продолжение.</small>}
        </div>
      </div>)}
    </div>}
    {candidate && <>
      <label>Предложение помощника<textarea rows={4} maxLength={4096} value={candidate.scene} disabled={disabled || d.stale}
        onChange={e => d.setCandidate({...candidate, scene: e.target.value})}/></label>
      {d.together && !!Object.keys(candidate.changes??{}).length && <div className="scene-plan">
        <small>Предлагаемые изменения карточки применятся вместе с описанием. Уберите лишние правки перед принятием.</small>
        {(Object.keys(candidate.changes!) as Detail[]).map(key=><div key={key} className="scene-change">
          <span><b>{labels[key]}</b> · {candidate.changes![key]}</span>
          <button type="button" className="text-button" disabled={disabled || d.stale} onClick={()=>{
            const changes={...candidate.changes};delete changes[key];d.setCandidate({...candidate,changes});
          }}>Пропустить</button>
        </div>)}
      </div>}
      <small className={d.stale ? 'lab-alert' : 'muted'}>{d.stale
        ? 'Исходное описание или настройки изменились. Отклоните предложение или верните прежние настройки.'
        : 'Отредактируйте описание или уточните его в диалоге. Отклонение сбросит контекст обсуждения.'}</small>
      <div className="reference-actions">
        <button type="button" className="button primary small" disabled={disabled || d.stale || !candidate.scene.trim() || candidate.scene.length > 4096}
          onClick={d.accept}><Check size={16}/>Принять описание</button>
        <button type="button" className="text-button" disabled={disabled} onClick={d.reject}>Отклонить</button>
      </div>
    </>}
    {d.together && <div className="chips" aria-label="Идеи для обсуждения">
      {['Ещё варианты','Удиви меня','Изменить атмосферу','Подобрать одежду','Предложить ракурс'].map(action=>
        <button type="button" key={action} disabled={!canAct || !!d.message.trim()} onClick={()=>d.send(ask,action)}>{action}</button>)}
    </div>}
    {d.together && !d.history.length && <small className="muted">Если описание пустое, первая отправленная фраза станет исходной идеей сцены.</small>}
    <label>Вопрос или уточнение<textarea rows={2} maxLength={600} disabled={disabled}
      placeholder={d.history.length ? 'Например, измени только освещение' : 'Как сделать сцену уютнее?'}
      value={d.message} onChange={e => d.setMessage(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          if (canSend) d.send(ask);
        }
      }}/></label>
    <div className="reference-actions">
      <button type="button" className="button subtle small" disabled={!canSend} onClick={() => d.send(ask)}>
        <Send size={15}/>{!d.message.trim() && !d.history.length ? (d.together?'Развить идею':'Предложить улучшения') : 'Отправить'}</button>
      {d.canContinue && <button type="button" className="text-button" disabled={!available || disabled || !!d.message || (candidate && !candidate.scene.trim())}
        onClick={() => d.send(ask, 'Продолжи предыдущий ответ с места остановки без повторений. Описание сцены оставь прежним.',true)}>Продолжить ответ</button>}
      <small className="muted">Ctrl + Enter</small>
    </div>
  </section>;
}

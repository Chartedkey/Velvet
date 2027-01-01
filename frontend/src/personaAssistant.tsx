import { useEffect, useRef, useState } from 'react';
import { Lock, LockOpen, RotateCcw, Sparkles, X } from 'lucide-react';
import { traitLabels, type Character, type Trait } from './api';
import { memoryWait, ModelSelect, useRun, type Run } from './labTools';
import './personaAssistant.css';

const labels = {
  name: 'Имя', age: 'Возраст', description: 'Краткое описание', biography: 'Биография',
  personality: 'Характер', speech: 'Манера речи', interests: 'Интересы',
  relationship: 'Контекст знакомства', greeting: 'Приветствие', system_prompt: 'System Prompt',
  ...traitLabels,
};
type Key = keyof typeof labels;
type Target = Key | 'all' | 'traits';
type Values = Record<Key, string | number>;
type Exchange = {message: string; reply: string};
type Result = Run & { draft: Partial<Values> & {reply?: string} };
const keys = Object.keys(labels) as Key[];
const traits = Object.keys(traitLabels) as Trait[];
export type Personality = Pick<Character, Exclude<Key, Trait | 'description' | 'system_prompt'> | 'traits'> &
  {description: string; system_prompt: string};

export function PersonaAssistant({ creating, profile, selected, refresh, apply, close }: {
  creating?: boolean; profile: Personality; selected?: string | null; refresh: () => void;
  apply: (next: Personality) => void | Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const {traits: scores, ...details} = profile;
  const original: Values = {...details, ...scores};
  const [values, setValues] = useState(original);
  const [locked, setLocked] = useState<Key[]>(profile.name.trim() ? (creating ? ['name'] : ['name', 'age']) : []);
  const [target, setTarget] = useState<Target>('all');
  const [model, setModel] = useState(selected || '');
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState<Exchange[]>([]);
  const [info, setInfo] = useState('');
  const run = useRun<Result>(refresh);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const busy = run.busy || saving;
  const needsIdentity = creating && (!String(values.name).trim() || !String(values.greeting).trim());
  const changed = keys.filter(k => original[k] !== values[k]);
  const editable = keys.filter(k => !locked.includes(k) &&
    (target === 'all' || target === k || (target === 'traits' && k in traitLabels)));
  const invalidAge = !Number.isInteger(values.age) || +values.age < 18 || +values.age > 120;
  const ready = !!model && !busy && !invalidAge;
  const hasIdea = message.trim() || history.length || keys.some(k => typeof values[k] === 'string' && String(values[k]).trim());

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [history]);

  function dismiss() {
    if (!busy && (!(changed.length || history.length || message.trim()) ||
        window.confirm('Закрыть помощника? Обсуждение и правки в этом окне будут потеряны.'))) close();
  }
  function ask(action: 'discuss' | 'generate') {
    setInfo('');
    const previous = history.length <= 3 ? history : [history[0], ...history.slice(-2)];
    const request = {model, action, message:message.trim(), previous, current:values, locked, target};
    void run.start('/lab/persona', request, ({draft}) => {
      if (action === 'discuss' && draft.reply) {
        setHistory([...history, {message:request.message, reply:draft.reply}]);
        setMessage('');
      } else if (action === 'generate') {
        const next = {...values};
        for (const k of editable) {
          const value = draft[k];
          if (value !== undefined) next[k] = value;
        }
        setValues(next);
        setInfo('Черновик готов. Проверьте предложенные изменения.');
        const first = preview.current?.querySelector<HTMLElement>('[data-key="' + editable[0] + '"]');
        first?.scrollIntoView({block:'nearest'});
      }
    });
  }
  async function accept() {
    const next = {...profile, traits:{...profile.traits}};
    for (const key of changed) {
      if (key in traitLabels) next.traits[key as Trait] = Number(values[key]);
      else if (key === 'age') next.age = Number(values.age);
      else Object.assign(next, {[key]:values[key]});
    }
    setSaving(true);
    setSaveError('');
    try { await apply(next); }
    catch (error) { setSaveError((error as Error).message); }
    finally { setSaving(false); }
  }
  function field(key: Key) {
    const label = labels[key];
    const fixed = locked.includes(key);
    const changedHere = changed.includes(key);
    const change = (value:string | number) => setValues({...values, [key]:value});
    const score = key in traitLabels;
    return <div key={key} data-key={key} className={'author-field' + (changedHere ? ' edited' : '')}>
      <div className="author-tools">
        <label htmlFor={'author-' + key}>{label}{score && ' · ' + values[key]}</label>
        {changedHere && <button type="button" className="icon-btn" title="Вернуть исходное значение"
          aria-label={'Вернуть · ' + label} disabled={busy || fixed} onClick={() => change(original[key])}>
          <RotateCcw size={15}/></button>}
        <button type="button" className="icon-btn" disabled={busy} aria-pressed={fixed}
          aria-label={(fixed ? 'Открепить · ' : 'Закрепить · ') + label} title={fixed ? 'Открепить' : 'Закрепить'}
          onClick={() => {
            setLocked(fixed ? locked.filter(k => k !== key) : [...locked, key]);
            if (target === key) setTarget('all');
          }}>{fixed ? <Lock size={15}/> : <LockOpen size={15}/>}</button>
      </div>
      {key === 'age' || score ? <input id={'author-' + key} type={score ? 'range' : 'number'} disabled={fixed || busy}
        min={score ? 0 : 18} max={score ? 100 : 120} value={key === 'age' && !values.age ? '' : values[key]}
        onChange={e => change(Number(e.target.value))}/> :
        key === 'name' ? <input id="author-name" maxLength={80} disabled={fixed || busy}
          value={values.name} onChange={e => change(e.target.value)}/> :
        <textarea id={'author-' + key} rows={key === 'system_prompt' ? 5 : 2} maxLength={4000}
          disabled={fixed || busy} value={values[key]} onChange={e => change(e.target.value)}/>}
      {changedHere && <small className="muted">Было · {original[key] === '' ? 'пусто' : original[key]}</small>}
    </div>;
  }
  return <dialog className="surface prompt-library author" ref={dialog} aria-labelledby="author-title"
    onCancel={e => {e.preventDefault(); dismiss();}}>
    <header>
      <h2 id="author-title"><Sparkles size={18}/> Помощник создания персонажа</h2>
      <button type="button" className="icon-btn" aria-label="Закрыть" disabled={busy} onClick={dismiss}><X size={18}/></button>
    </header>
    <div className="author-body">
      <section className="lab-options">
        <ModelSelect value={model} set={setModel} disabled={busy} selected={selected}/>
        <small className="muted">Модель получит поля личности, первую и две последние пары реплик обсуждения. Фото, чат и память останутся вне запроса.</small>
        {!!history.length && <>
          <div className="author-thread" role="log" ref={thread}>{history.map((item, index) =>
            <div key={index}><p>{item.message}</p><p>{item.reply}</p></div>)}</div>
          <button type="button" disabled={busy} className="text-button" onClick={() => {
            if (window.confirm('Очистить обсуждение? Черновик останется.')) setHistory([]);
          }}>Очистить обсуждение</button>
        </>}
        <label>Замысел или пожелание
          <textarea rows={4} maxLength={1200} value={message} disabled={busy} onChange={e => setMessage(e.target.value)}
            placeholder={history.length ? 'Ответьте помощнику или уточните детали…' : 'Например, Лера, 29 лет, реставратор. Мы соседи. Любит сухой юмор и часто спорит со мной.'}/>
        </label>
        <button type="button" className="button subtle" disabled={!ready || !message.trim()}
          onClick={() => ask('discuss')}>Обсудить идею</button>
        <label>Что изменить<select disabled={busy} value={target} onChange={e => setTarget(e.target.value as Target)}>
          <option value="all">Все незакреплённые поля</option>
          <option value="traits">Только ползунки характера</option>
          {keys.map(k => <option key={k} value={k} disabled={locked.includes(k)}>{labels[k]}</option>)}
        </select></label>
        {run.active ? <button type="button" className="button subtle" disabled={run.cancelling}
          onClick={() => void run.cancel()}>{run.cancelling ? 'Останавливаем…' : 'Остановить'}</button> :
          <button type="button" className="button primary" disabled={!ready || !editable.length || !hasIdea}
            onClick={() => ask('generate')}><Sparkles size={16}/>{target === 'all' ? 'Заполнить анкету' :
              target === 'traits' ? 'Настроить ползунки' : 'Переработать поле'}</button>}
        {invalidAge && <small role="alert">Укажите целый возраст от 18 до 120 лет.</small>}
        {!editable.length && <small>Открепите хотя бы одно из выбранных полей.</small>}
        {run.busy && <small role="status">{run.result?.phase === 'waiting_vram' ? memoryWait(run.result) :
          run.result?.phase === 'queued' ? 'Ожидание в очереди…' : 'Помощник готовит ответ…'}</small>}
        {run.error && <div role="alert" className="lab-alert">{run.error}</div>}
        {run.result?.status === 'cancelled' && !busy && <small>Запрос остановлен. Черновик сохранён в этом окне.</small>}
        {info && <small role="status">{info}</small>}
      </section>
      <div className="author-preview" ref={preview}>
        <h3>Черновик анкеты</h3>
        <small className="muted">Замок защищает поле от правок в этом окне. Стрелка возвращает исходное значение.</small>
        <div className="form-grid">{field('name')}{field('age')}</div>
        {keys.filter(k => k !== 'name' && k !== 'age' && !(k in traitLabels)).map(field)}
        <h3>Черты характера</h3>
        <div className="form-grid">{traits.map(field)}</div>
      </div>
    </div>
    <footer>
      {saveError ? <small role="alert" className="error">{saveError}</small> :
        <small className="muted">{creating ? (needsIdentity ? 'Для создания нужны имя и приветствие.' :
          'У нового персонажа будет отдельный чат с этим приветствием.') :
          'Изменено полей · ' + changed.length + '. После переноса сохраните персонажа.'}</small>}
      <button type="button" className="button primary" disabled={busy || !changed.length || invalidAge || needsIdentity}
        onClick={() => void accept()}>{creating ? 'Создать персонажа' : 'Перенести в анкету'}</button>
    </footer>
  </dialog>;
}

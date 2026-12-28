import { useEffect, useRef, useState } from 'react';
import { Bookmark, Library, Trash2, X } from 'lucide-react';
import { request } from './api';

export type PromptText = {
  scene?: string; original?: string;
  generation?: {profile:string; model:string; params:Record<string,string|number>};
  positive: string; negative: string; seed?: number;
  face?: { prompt: string; negative?: string };
};
type Saved = PromptText & { id: string; title: string };
type List = { prompts: Saved[] };
const endpoint = '/lab/prompts';
const recent = '/lab/prompt-history';
type Entry = PromptText & { id:string; created:string };
type Archive = {enabled:boolean; prompts:Entry[]};

export function useArchive(visible:boolean) {
  const [enabled,setEnabled] = useState<boolean>();
  const [error,setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void request<Archive>(recent).then(data => {if (active) {setEnabled(data.enabled); setError('');}})
      .catch(e => {if (active) setError(e.message);});
    return () => {active=false;};
  }, [visible]);
  function record(text:PromptText) {
    if (!enabled || !text.scene?.trim()) return;
    void request<{enabled:boolean}>(recent,'POST',text).then(()=>setError('')).catch(e=>setError(e.message));
  }
  return {enabled,setEnabled,error,record};
}

function contents(item:Saved|Entry):PromptText {
  const {scene,original,positive,negative,face,seed,generation}=item;
  return {scene,original,positive,negative,face,seed,generation};
}

function Preview({text}: {text: PromptText}) {
  return <div className="prompt-preview">
    {text.original && <p><b>Исходная идея</b>{text.original}</p>}
    {text.scene && <p><b>Описание сцены</b>{text.scene}</p>}
    {text.positive && <p>{text.positive}</p>}
    {text.generation && <small className="muted">{[text.generation.model, text.generation.profile,
      ...Object.entries(text.generation.params).map(([k,v])=>({width:'Ширина',height:'Высота',steps:'Шаги',cfg:'CFG',
        sampler:'Сэмплер',scheduler:'Планировщик',clip_skip:'Слой CLIP'}[k]||k)+' '+v)].filter(Boolean).join(' · ')}</small>}
    {text.negative && <p><b>Исключить</b>{text.negative}</p>}
    {text.face && <p><b>Лицо</b>{text.face.prompt}</p>}
    {text.face?.negative !== undefined && <p><b>Исключить для лица</b>{text.face.negative || 'Без исключений'}</p>}
  </div>;
}

export function PromptLibrary({draft: initial, close, apply, hasNegative, resume, archive, profile}: {
  draft?: PromptText; close: (message?: string) => void; apply: (text: PromptText, settings?:boolean) => void; hasNegative: boolean;
  resume:(scene:string,original?:string)=>void; profile:string; archive:ReturnType<typeof useArchive>;
}) {
  const [draft,setDraft] = useState(initial);
  const [history,setHistory] = useState<Archive>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<Saved[]>([]);
  const [busy, setBusy] = useState(!draft);
  const [error, setError] = useState('');
  const [withSeed, setWithSeed] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    if (!draft) {
      void request<List>(endpoint).then(data => setItems(data.prompts))
        .catch(e => setError(e.message)).finally(() => setBusy(false));
    }
    return () => element.close();
  }, [draft]);

  async function loadHistory(method='GET',enabled?:boolean) {
    if (method==='DELETE' && !window.confirm('Очистить историю описаний на диске? Избранное сохранится.')) return;
    setError(''); setBusy(true);
    try {
      const data = await request<Archive>(recent,method,enabled===undefined?undefined:{enabled});
      archive.setEnabled(data.enabled); setHistory(data);
    } catch (e) {setError((e as Error).message);} finally {setBusy(false);}
  }

  async function save(text: PromptText) {
    setError(''); setBusy(true);
    try {
      await request(endpoint, 'POST', {...text, title:title.trim(), seed:withSeed ? text.seed : undefined});
      close('Промт «' + title.trim() + '» сохранён.');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function remove(item: Saved) {
    if (!window.confirm('Удалить промт «' + item.title + '» из библиотеки?')) return;
    setError(''); setBusy(true);
    try { setItems((await request<List>(endpoint + '/' + item.id, 'DELETE')).prompts); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const list: (Saved|Entry)[] = history?.prompts ?? items;
  const matches = list.filter(item =>
    ['title' in item ? item.title : '', item.scene, item.original, item.generation?.model, item.positive, item.negative, item.face?.prompt, item.face?.negative]
      .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const seed = draft?.seed;
  return <dialog ref={dialog} className="surface prompt-library" aria-labelledby="prompt-heading"
    onCancel={event => {event.preventDefault(); if (!busy) close();}}>
    <div className="lab-options">
      <header>
        <h2 id="prompt-heading">{draft ? <><Bookmark size={18}/>Сохранить промт</> : <><Library size={18}/>Мои промты</>}</h2>
        <button className="icon-btn" type="button" aria-label="Закрыть" disabled={busy}
          onClick={() => close()}><X size={18}/></button>
      </header>
      {draft ? <form onSubmit={e => {e.preventDefault(); if (!busy && title.trim()) void save(draft);}}>
        <label>Название промта<input required autoFocus maxLength={80} value={title} disabled={busy}
          placeholder="Например, Лес на рассвете" onChange={e => setTitle(e.target.value)}/></label>
        <Preview text={draft}/>
        {seed !== undefined && Number.isSafeInteger(seed) && seed >= 0
          ? <label className="check"><input type="checkbox" checked={withSeed} disabled={busy}
              onChange={e => setWithSeed(e.target.checked)}/>Сохранить Seed {seed}</label>
          : draft.positive && <small className="muted">Чтобы сохранить случайный Seed, выберите «Сохранить промт результата» после генерации.</small>}
        <small className="muted">Тексты хранятся на этом компьютере в Data/saved-prompts.json в открытом виде.
          Фотографии не сохраняются.</small>
        <button className="button primary" disabled={!title.trim() || busy}>Сохранить в библиотеку</button>
      </form> : <>
        <div className="segmented prompt-method">
          <button type="button" disabled={busy} aria-pressed={!history}
            onClick={()=>{setHistory(undefined);setError('');}}>Избранное</button>
          <button type="button" disabled={busy} aria-pressed={!!history} onClick={()=>void loadHistory()}>История описаний</button>
        </div>
        {history && <>
          <label className="check"><input type="checkbox" checked={history.enabled} disabled={busy}
            onChange={e=>void loadHistory('PUT',e.target.checked)}/>Сохранять историю на этом компьютере</label>
          <small className="muted">До 100 отправленных и принятых описаний и вариантов промтов в Data/prompt-history.json в открытом виде.
            Без реплик обсуждения и фотографий. Отключение сохранит прежние записи.</small>
          <button type="button" className="text-button" disabled={busy || !history.prompts.length}
            onClick={()=>void loadHistory('DELETE')}>Очистить историю на диске</button>
        </>}
        <label>Поиск по названию и тексту<input type="search" autoFocus value={query} onChange={e => setQuery(e.target.value)}/></label>
        <small className="muted">Открытие описания начинает новое обсуждение. Подстановка текста сохраняет настройки и выбор модели.
          Генерация запускается отдельно.</small>
        {!hasNegative && <small className="muted">Текущий профиль пропускает негативный промт.</small>}
        {busy && <small role="status">Обновляем список…</small>}
        {!busy && !error && !matches.length && <p>{list.length ? 'Ничего не найдено.' : 'Здесь появятся сохранённые промты.'}</p>}
        {matches.map(item => <article key={item.id}>
          <div className="reference-actions">
            {'title' in item ? <><strong>{item.title}</strong>
            <button type="button" className="icon-btn" aria-label={'Удалить ' + item.title}
              disabled={busy} onClick={() => void remove(item)}><Trash2 size={16}/></button></> :
              <><strong>{new Date(item.created).toLocaleString('ru-RU')}</strong>
                <button type="button" className="text-button" disabled={busy} onClick={()=>setDraft(contents(item))}>В избранное</button></>}
          </div>
          <Preview text={item}/>
          <div className="reference-actions">
            {item.original && <button type="button" className="text-button" disabled={busy}
              onClick={()=>resume(item.original!)}>Открыть исходную идею</button>}
            {item.scene && <button type="button" className="button subtle small" disabled={busy}
              onClick={()=>resume(item.scene!,item.original)}>Обсудить описание</button>}
            {item.positive && <button type="button" className="button subtle small" disabled={busy}
              onClick={() => apply({...item,seed:undefined})}>Подставить текст</button>}
            {item.positive && item.generation?.profile===profile && !!Object.keys(item.generation.params).length &&
              <button type="button" className="text-button" disabled={busy}
                onClick={()=>apply(item,true)}>С параметрами{item.seed!==undefined?' и Seed':''}</button>}
            {item.positive && item.seed !== undefined && <button type="button" className="button subtle small" disabled={busy}
              onClick={() => apply(item)}>С Seed {item.seed}</button>}
          </div>
        </article>)}
      </>}
      {error && <div role="alert" className="lab-alert">{error}</div>}
    </div>
  </dialog>;
}

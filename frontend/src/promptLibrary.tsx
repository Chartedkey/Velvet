import { useEffect, useRef, useState } from 'react';
import { Bookmark, Library, Trash2, X } from 'lucide-react';
import { request } from './api';

export type PromptText = {
  positive: string; negative: string; seed?: number;
  face?: { prompt: string; negative?: string };
};
type Saved = PromptText & { id: string; title: string };
type List = { prompts: Saved[] };
const endpoint = '/lab/prompts';

function Preview({text}: {text: PromptText}) {
  return <div className="prompt-preview">
    <p>{text.positive}</p>
    {text.negative && <p><b>Исключить</b>{text.negative}</p>}
    {text.face && <p><b>Лицо</b>{text.face.prompt}</p>}
    {text.face?.negative !== undefined && <p><b>Исключить для лица</b>{text.face.negative || 'Без исключений'}</p>}
  </div>;
}

export function PromptLibrary({draft, close, apply, hasNegative}: {
  draft?: PromptText; close: (message?: string) => void; apply: (text: PromptText) => void; hasNegative: boolean;
}) {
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
  const matches = items.filter(item =>
    [item.title, item.positive, item.negative, item.face?.prompt, item.face?.negative]
      .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const seed = draft?.seed;
  return <dialog ref={dialog} className="surface prompt-library" aria-labelledby="prompt-heading"
    onCancel={event => {event.preventDefault(); if (!busy || !draft) close();}}>
    <div className="lab-options">
      <header>
        <h2 id="prompt-heading">{draft ? <><Bookmark size={18}/>Сохранить промт</> : <><Library size={18}/>Мои промты</>}</h2>
        <button className="icon-btn" type="button" aria-label="Закрыть" disabled={busy && !!draft}
          onClick={() => close()}><X size={18}/></button>
      </header>
      {draft ? <form onSubmit={e => {e.preventDefault(); if (!busy && title.trim()) void save(draft);}}>
        <label>Название промта<input required autoFocus maxLength={80} value={title} disabled={busy}
          placeholder="Например, Лес на рассвете" onChange={e => setTitle(e.target.value)}/></label>
        <Preview text={draft}/>
        {seed !== undefined && Number.isSafeInteger(seed) && seed >= 0
          ? <label className="check"><input type="checkbox" checked={withSeed} disabled={busy}
              onChange={e => setWithSeed(e.target.checked)}/>Сохранить Seed {seed}</label>
          : <small className="muted">Чтобы сохранить случайный Seed, выберите «Сохранить промт результата» после генерации.</small>}
        <small className="muted">Тексты хранятся на этом компьютере в Data/saved-prompts.json в открытом виде.
          Фотографии и настройки модели в запись не входят.</small>
        <button className="button primary" disabled={!title.trim() || busy}>Сохранить в библиотеку</button>
      </form> : <>
        <label>Поиск по названию и тексту<input type="search" autoFocus value={query} onChange={e => setQuery(e.target.value)}/></label>
        <small className="muted">Выберите промт, чтобы заполнить поля. Модель и настройки останутся прежними.
          Генерация запускается отдельно.</small>
        {!hasNegative && <small className="muted">Текущий профиль пропускает негативный промт.</small>}
        {busy && <small role="status">Обновляем список…</small>}
        {!busy && !error && !matches.length && <p>{items.length ? 'Ничего не найдено.' : 'Здесь появятся сохранённые промты.'}</p>}
        {matches.map(item => <article key={item.id}>
          <div className="reference-actions">
            <strong>{item.title}</strong>
            <button type="button" className="icon-btn" aria-label={'Удалить ' + item.title}
              disabled={busy} onClick={() => void remove(item)}><Trash2 size={16}/></button>
          </div>
          <Preview text={item}/>
          <div className="reference-actions">
            <button type="button" className="button subtle small" disabled={busy}
              onClick={() => apply({...item,seed:undefined})}>Подставить текст</button>
            {item.seed !== undefined && <button type="button" className="button subtle small" disabled={busy}
              onClick={() => apply(item)}>С Seed {item.seed}</button>}
          </div>
        </article>)}
      </>}
      {error && <div role="alert" className="lab-alert">{error}</div>}
    </div>
  </dialog>;
}

import { useEffect, useId, useRef, useState } from 'react';
import { NotebookPen, X } from 'lucide-react';
import { request } from './api';

export function ModelNote({file, text, saved, ollama = false}: {
  ollama?: boolean; file: string; text: string; saved: (notes: Record<string,string>) => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const editing = draft !== undefined;
  useEffect(() => {
    if (!editing) return;
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, [editing]);
  function close() {
    if (!busy && (draft === text || window.confirm('Закрыть без сохранения изменений?'))) setDraft(undefined);
  }
  async function save(value: string) {
    if (!value && !window.confirm('Удалить заметку об этой модели?')) return;
    setBusy(true); setError('');
    try {
      saved(await request<Record<string,string>>(ollama ? '/lab/ollama/notes' : '/lab/models/notes', 'PUT', {key:file, text:value}));
      setDraft(undefined);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="model-note">
    <button className="text-button" onClick={() => {setError(''); setDraft(text);}}>
      <NotebookPen size={15}/>{text ? 'Моя заметка · изменить' : 'Добавить заметку'}</button>
    {text && <p>{text}</p>}
    {editing && <dialog ref={dialog} className="surface prompt-library" aria-labelledby={title}
      onCancel={e => { e.preventDefault(); close(); }}>
      <div className="lab-options">
        <header><h2 id={title}>Моя заметка</h2>
          <button className="icon-btn" aria-label="Закрыть" disabled={busy} onClick={close}><X size={17}/></button></header>
        <small className="model-file">{file}</small>
        <label>Что получается хорошо, а что стоит учитывать?
          <textarea maxLength={2000} rows={6} disabled={busy} value={draft} onChange={e => setDraft(e.target.value)}
            placeholder={ollama ? "Например, хорошо пишет по-русски, иногда повторяется." : "Например, хорошо передаёт освещение, но путает одежду двух персонажей."}/></label>
        <small className="muted">{ollama ? 'Для этого имени и тега Ollama.' : 'Общая для всех настроек этого файла.'} Хранится на компьютере отдельно от промтов и конфигураций.</small>
        {error && <div role="alert" className="lab-alert">{error}</div>}
        <div className="reference-actions">
          <button className="button primary" disabled={busy || !draft.trim() || draft.trim() === text}
            onClick={() => void save(draft.trim())}>Сохранить заметку</button>
          {text && <button className="text-button" disabled={busy} onClick={() => void save('')}>Удалить заметку</button>}
        </div>
      </div>
    </dialog>}
  </div>;
}

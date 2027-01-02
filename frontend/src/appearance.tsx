import { useEffect, useRef, useState } from 'react';
import { BookUser, ImagePlus, ScanFace, X } from 'lucide-react';
import { request } from './api';
import { FaceCrop, initialCrop, type Crop, type Photo } from './faceCrop';
import { readPhoto } from './faceDetail';
import { ModelSelect, useRun, type Run } from './labTools';

import { portraitUrl, type Card } from './looks';
type Action = { close: () => void; apply: (text: string) => void };
const phases: Record<string, string> = {
  queued: 'Ожидание в очереди', starting: 'Запуск Ollama', checking: 'Проверка модели и памяти',
  comfy_stop: 'Остановка ComfyUI', waiting_vram: 'Проверка видеопамяти', loading: 'Загрузка модели',
  generating: 'Описание внешности', releasing: 'Освобождение памяти',
};

function useDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return ref;
}

function PhotoDialog({ selected, refresh, close, apply }: Action & { selected?: string | null; refresh: () => void }) {
  const ref = useDialog();
  const [consent, setConsent] = useState(false);
  const [photo, setPhoto] = useState<Photo>();
  const [crop, setCrop] = useState<Crop>();
  const [model, setModel] = useState(selected || '');
  const [reading, setReading] = useState(false);
  const [issue, setIssue] = useState('');
  const [draft, setDraft] = useState<string>();
  const run = useRun<Run & { appearance?: string }>(refresh);
  const busy = reading || run.busy;
  useEffect(() => {
    if (run.result?.status === 'completed' && run.result.appearance) {
      setDraft(run.result.appearance);
      ref.current?.scrollTo(0, 0);
    }
  }, [run.result, ref]);
  async function pick(file: File) {
    setIssue(''); setPhoto(undefined); setCrop(undefined); setReading(true);
    try {
      const next = await readPhoto(file, 16000000);
      if (Math.min(next.width, next.height) < 32) throw new Error();
      setPhoto(next); setCrop(initialCrop(next));
    } catch { setIssue('Выберите статичный JPG, PNG или WebP от 32 пикселей до 16 Мп и 8 МиБ.'); }
    finally { setReading(false); }
  }
  function dismiss() {
    if (!busy && (draft === undefined || window.confirm('Закрыть без переноса описания в анкету?'))) close();
  }
  return <dialog ref={ref} className="surface prompt-library appearance-dialog" aria-labelledby="photo-title"
    onCancel={e => {e.preventDefault(); dismiss();}}>
    <div className="lab-options">
      <header><h2 id="photo-title"><ScanFace size={19}/>Описать по фото</h2>
        <button type="button" className="icon-btn" aria-label="Закрыть" disabled={busy} onClick={dismiss}><X size={18}/></button></header>
      {draft !== undefined ? <>
        <small>Проверьте черты лица или мордочки. Уберите случайные детали одежды и фона. Сходство по описанию может различаться.</small>
        <label>Черновик внешности<textarea rows={6} value={draft} maxLength={800} onChange={e => setDraft(e.target.value)}/></label>
        <small className="muted">{draft.length} / 800 · Перенесите текст в анкету и сохраните персонажа. Фотография к нему не прикрепляется.</small>
        <div className="reference-actions">
          <button type="button" className="button primary" disabled={!draft.trim() || draft.length > 800}
            onClick={() => apply(draft.trim())}>Перенести в анкету</button>
          <button type="button" className="text-button" onClick={() => {
            if (draft === run.result?.appearance || window.confirm('Отбросить изменения черновика?')) setDraft(undefined);
          }}>Вернуться к фото</button>
        </div>
      </> : <>
        <small>Выделите одного персонажа. Локальная Ollama получит только область в рамке. Velvet не сохранит этот снимок в галерее или референсах.</small>
        <label className="check"><input type="checkbox" checked={consent} disabled={busy}
          onChange={e => {setConsent(e.target.checked); setPhoto(undefined); setCrop(undefined);}}/>
          Подтверждаю право использовать фото и согласие всех изображённых людей (18+)</label>
        <div className="reference-actions">
          <label className="button subtle small"><ImagePlus size={16}/>{photo ? 'Заменить фото' : 'Выбрать фото'}
            <input type="file" aria-label="Фото для описания" accept="image/jpeg,image/png,image/webp" disabled={busy || !consent}
              onChange={e => {const file = e.target.files?.[0]; if (file) void pick(file); e.target.value = '';}}/></label>
          <small className="muted">JPG, PNG, WebP · до 8 МиБ и 16 Мп</small>
        </div>
        {issue && <small className="lab-alert" role="alert">{issue}</small>}
        {photo && crop && <FaceCrop photo={photo} crop={crop} disabled={busy} set={setCrop}/>}
        <ModelSelect value={model} set={setModel} disabled={busy} selected={selected}/>
        <small className="muted">Нужна модель с поддержкой изображений (vision). Перед анализом Velvet проверит модель и при необходимости остановит свой ComfyUI согласно настройкам помощника.</small>
        {run.active && <small role="status">{run.cancelling ? 'Останавливаем анализ…' : (phases[run.result?.phase || ''] || 'Подготовка') + '…'}</small>}
        {run.error && <div role="alert" className="lab-alert">{run.error}</div>}
        {run.result?.status === 'cancelled' && <small>Анализ остановлен. Анкета осталась без изменений.</small>}
        {run.active ? <button type="button" className="button subtle" disabled={run.cancelling} onClick={() => void run.cancel()}>Остановить анализ</button>
          : <button type="button" className="button primary" disabled={!model || !photo || !crop || !consent || busy}
            onClick={() => void run.start('/lab/appearance', {model, consent, data:photo!.url.split(',')[1], crop})}>Получить описание</button>}
      </>}
    </div>
  </dialog>;
}

export function DescribePhoto({current, apply, enabled, selected, refresh, disabled}: {
  current: string; apply: (text: string) => void; enabled: boolean; selected?: string | null; refresh: () => void; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <div className="reference-actions">
    <button type="button" className="button subtle small" disabled={!enabled || disabled} onClick={() => setOpen(true)}>
      <ScanFace size={16}/>Описать по фото</button>
    <small className="muted">{enabled ? 'Локальный анализ · текст можно исправить' : 'Анализ фото доступен в установленном Velvet с Ollama.'}</small>
    {open && <PhotoDialog selected={selected} refresh={refresh} close={() => setOpen(false)} apply={text => {
      if (current.trim() && current !== text && !window.confirm('Заменить текущий текст внешности в анкете?')) return;
      apply(text); setOpen(false);
    }}/>}
  </div>;
}

function LibraryDialog({close, apply}: {close:()=>void;apply:(text:string,name:string,outfit:string)=>void}) {
  const ref = useDialog();
  const [items, setItems] = useState<Card[]>();
  const [id, setId] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [outfit,setOutfit]=useState('');
  const [choice,setChoice]=useState('');
  const card = items?.find(item => item.id === id);
  useEffect(() => {
    const controller = new AbortController();
    void request<{items: Card[]}>('/lab/appearances', 'GET', undefined, controller.signal)
      .then(data => setItems(data.items)).catch(e => {if (!controller.signal.aborted) setError(e.message);});
    return () => controller.abort();
  }, []);
  const discard = () => !card || (card.appearance === text && !outfit && !choice) || window.confirm('Закрыть без переноса изменений в сцену?');
  return <dialog ref={ref} className="surface prompt-library appearance-dialog" aria-labelledby="library-title"
    onCancel={e => {e.preventDefault(); if (discard()) close();}}>
    <div className="lab-options">
      <header><h2 id="library-title"><BookUser size={18}/>Библиотека внешности</h2>
        <button type="button" className="icon-btn" aria-label="Закрыть" onClick={() => {if (discard()) close();}}><X size={18}/></button></header>
      {error ? <div role="alert" className="lab-alert">{error}</div> : !items ? <small>Загрузка анкет…</small> : !items.length ?
        <small>Нет сохранённых описаний. Введите внешность вручную в помощнике промтов.</small> : <>
        <label>Персонаж для сцены<select value={id} onChange={e => {
          const next = items.find(item => item.id === e.target.value);
          if (next && discard()) {setId(next.id); setText(next.appearance);setOutfit('');setChoice('');}
        }}>
          <option value="" disabled>Выберите персонажа</option>
          {items.map(item => <option value={item.id} key={item.id}>{item.name}{!item.appearance.trim() && ' · без описания'}</option>)}
        </select></label>
        <small className="muted">Здесь можно изменить текст для одной сцены. Анкета и активный чат сохранятся без изменений.</small>
        {card && <>
          {card.portrait && <div className="avatar-editor"><img src={portraitUrl(card)} alt="Основной портрет"/>
            <small>В помощник попадёт только текст. Портрет для SDXL подключается отдельно в расширенном режиме.</small></div>}
          <label>Текст для этой сцены<textarea rows={6} value={text} placeholder="В анкете пока нет описания. Введите черты вручную."
            onChange={e => setText(e.target.value)}/></label>
          <small className={text.length > 800 ? 'model-warning' : 'muted'}>{text.length} / 800
            {text.length > 800 && ' · Сократите текст для помощника. Оригинал останется в анкете.'}</small>
          <label>Комплект одежды<select value={choice} onChange={e=>{
            const name=e.target.value;
            setChoice(name);setOutfit(card.outfits?.find(o=>o.name===name)?.description || '');
          }}>
            <option value="">Без комплекта · по сцене</option>
            {card.outfits?.map(item=><option key={item.name}>{item.name}</option>)}
          </select></label>
          <label>Одежда для этой сцены<textarea rows={2} maxLength={400} value={outfit} onChange={e=>setOutfit(e.target.value)}/></label>
          <button type="button" className="button primary" disabled={!text.trim() || text.length > 800}
            onClick={() => apply(text.trim(),card.name,outfit.trim())}>Подставить внешность</button>
        </>}
      </>}
    </div>
  </dialog>;
}

export function AppearanceLibrary({disabled, current, apply,label}: {label?:string; disabled: boolean; current: string; apply: (text: string, name:string, outfit:string) => void}) {
  const [open, setOpen] = useState(false);
  return <div>
    <button type="button" className="button subtle small" disabled={disabled} onClick={() => setOpen(true)}>
      <BookUser size={16}/>{label??'Библиотека внешности'}</button>
    {open && <LibraryDialog close={() => setOpen(false)} apply={(text,name,outfit) => {
      if (current.trim() && current !== text && !window.confirm('Заменить внешность в помощнике промтов?')) return;
      apply(text,name,outfit); setOpen(false);
    }}/>}
  </div>;
}

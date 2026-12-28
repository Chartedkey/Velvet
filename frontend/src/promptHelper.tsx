import { useRef, useState } from 'react';
import { AppearanceLibrary } from './appearance';
import { type Ask, SceneDiscussion, useDiscussion } from './sceneDiscussion';
import { MessageCircle, Sparkles } from 'lucide-react';
import { ModelSelect, useRun } from './labTools';
import type { PromptText, useArchive } from './promptLibrary';
import type { Run } from './labTools';

const styles: Record<string, string> = {
  auto: 'Авто · из описания', photo: 'Фотореализм', cinematic: 'Кинематографичный', anime: 'Аниме',
  digital: 'Цифровая иллюстрация', cartoon: 'Мультяшный', semi: 'Полуреализм', custom: 'Свой стиль',
};

type Draft = { positive: string; negative?: string };

type Version = {
  scene: string; original?: string; draft: Draft; settings: string; number: number;
  options: {mode: string; art: string; customArt: string; appearance: string; negative: boolean; weights: boolean};
};
type Response = Run & { draft?: Draft; proposal?: { reply: string; scene: string } };

export function usePrompt(refresh: () => void, profile: string, style: string, signature: string, archive:ReturnType<typeof useArchive>) {
  const [mode, setMode] = useState('original');
  const [art, setArt] = useState('auto');
  const [custom, setCustom] = useState('');
  const [appearance, setAppearance] = useState('');
  const customArt = art === 'custom' ? custom.trim() : '';
  const [scene, changeScene] = useState('');
  const [original, setOriginal] = useState<string>();
  const description = {scene, original};
  function setScene(value:string) {
    setOriginal(undefined);
    changeScene(value);
  }
  function accept(value:string) {
    const first = original ?? scene;
    const source = first===value ? undefined : first;
    setOriginal(source);
    changeScene(value);
    archive.record({scene:value, original:source, positive:'',negative:''});
  }
  const [model, setModel] = useState('');
  const [negative, setNegative] = useState(false);
  const [emphasis, setEmphasis] = useState(false);
  const canWeight = profile === 'illustrious' && style !== 'natural' && mode !== 'translate';
  const weights = canWeight && emphasis;
  const [applied, setApplied] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [index, setIndex] = useState(0);
  const [asking, setAsking] = useState(false);
  const run = useRun<Response>(refresh);
  const source = JSON.stringify([mode, model, profile, style, signature, art, customArt, appearance]);
  const settings = JSON.stringify([source, negative, weights]);
  const dialog = useDiscussion(scene, accept, source);
  const current = versions[index];
  const stale = !!current && (current.settings !== settings || current.scene !== scene);
  const base = {profile, model, mode, style, art, custom_art: customArt, appearance};
  function remember(draft: Draft) {
    archive.record({...description, positive:draft.positive, negative:draft.negative??''});
    const version = {...description, draft, settings,
      options: {mode, art, customArt, appearance, negative, weights}, number: (versions[0]?.number ?? 0) + 1};
    setVersions([version, ...versions].slice(0, 10));
    setIndex(0);
    setApplied(false);
  }
  function start(canNegate: boolean) {
    archive.record({...description, positive:'', negative:''});
    setAsking(false);
    void run.start('/lab/prompt', {...base, scene, negative: canNegate && negative, weights}, result => {
      if (result.draft) remember(result.draft);
    });
  }
  const canRestore = !!current && (scene !== current.scene || mode !== current.options.mode ||
    art !== current.options.art || customArt !== current.options.customArt || appearance !== current.options.appearance ||
    negative !== current.options.negative || (canWeight && weights !== current.options.weights));
  const ask: Ask = (working, discussion, receive) => {
    archive.record({...description, positive:'', negative:''});
    setAsking(true);
    void run.start('/lab/prompt', {...base, scene: working, discussion}, result => {
      if (result.proposal) receive(result.proposal);
    });
  };
  function reset() {
    if (!window.confirm('Очистить обсуждение и варианты этой сессии? Описание, поля генерации и история на диске сохранятся.')) return;
    dialog.reset();
    setVersions([]);
    setIndex(0);
    setApplied(false);
    run.clear();
  }
  function choose(i: number) {
    setIndex(i);
    setApplied(false);
  }
  function restore() {
    if (!current || !window.confirm('Вернуть описание, внешность и настройки помощника для этого варианта? Модели и формат промта сохранятся. Текущее обсуждение будет очищено.')) return;
    const saved = current.options;
    setMode(saved.mode);
    setArt(saved.art);
    if (saved.art === 'custom') setCustom(saved.customArt);
    setAppearance(saved.appearance);
    setNegative(saved.negative);
    setEmphasis(saved.weights);
    dialog.reset();
    changeScene(current.scene);
    setOriginal(current.original);
    setApplied(false);
  }
  function resume(value:string, first?:string) {
    dialog.reset(); dialog.setOpen(true);
    if (mode==='original') setMode('adapt');
    run.clear(); changeScene(value); setOriginal(first); setApplied(false);
    setVersions([]); setIndex(0);
  }
  return { resume, description, archive, art, setArt, custom, setCustom, appearance, setAppearance, mode, setMode, scene, setScene, model, setModel, negative, setNegative, run, start,
    canWeight, weights, setEmphasis, dialog, ask, asking, versions, index, current, reset, choose, restore, canRestore, remember,
    stale, applied, setApplied, ready: mode === 'original' || (applied && !stale && !(dialog.open && (dialog.candidate || dialog.message.trim()))) };
}

function EditDraft({draft, disabled, save}: {draft: Draft; disabled: boolean; save: (value: Draft) => void}) {
  const box = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState<Draft>({positive: ""});
  const changed = draft.positive !== value.positive || draft.negative !== value.negative;
  function cancel() {
    if (!changed || window.confirm('Закрыть без сохранения правок?')) box.current?.close();
  }
  return <>
    <button type="button" className="text-button" disabled={disabled}
      onClick={() => {setValue(draft); box.current?.showModal();}}>Изменить промт</button>
    <dialog ref={box} className="surface prompt-library" aria-label="Правка промта"
      onCancel={e => {e.preventDefault(); cancel();}}>
      <div className="lab-options">
        <h2>Правка промта</h2>
        <label>Текст промта<textarea rows={6} value={value.positive} maxLength={4096}
          onChange={e => setValue({...value, positive:e.target.value})}/></label>
        {value.negative !== undefined && <label>Исключить из изображения<textarea rows={3} value={value.negative}
          maxLength={4096} onChange={e => setValue({...value, negative:e.target.value})}/></label>}
        <small className="muted">Исходный вариант останется в истории этой сессии. Для постоянного хранения используйте «Сохранить промт» после переноса.</small>
        <div className="reference-actions">
          <button type="button" className="button primary small" disabled={!value.positive.trim() || !changed}
            onClick={() => {box.current?.close(); save(value);}}>Добавить вариант</button>
          <button type="button" className="text-button" onClick={cancel}>Отмена</button>
        </div>
      </div>
    </dialog>
  </>;
}

export function PromptHelper({ helper: h, disabled, selected, canNegate, apply, save }: {
  helper: ReturnType<typeof usePrompt>; disabled: boolean; selected?: string | null; canNegate: boolean;
  save: (text: PromptText) => void; apply: (draft: Draft) => void;
}) {
  const { run } = h;
  const draft = h.current?.draft;
  const available = !!h.scene.trim() && !!h.model && (h.art !== 'custom' || !!h.custom.trim());
  const pending = h.dialog.open && (!!h.dialog.candidate || !!h.dialog.message.trim());
  return <>
    <label className="check"><input type="checkbox" checked={h.mode !== 'original'} disabled={disabled}
      onChange={e => h.setMode(e.target.checked ? 'adapt' : 'original')}/>Помощник промтов</label>
    {h.mode !== 'original' && <div className="lab-helper">
      <div className="segmented prompt-method" role="group" aria-label="Способ подготовки промта">
        <button type="button" disabled={disabled} aria-pressed={!h.dialog.open} onClick={() => h.dialog.setOpen(false)}>
          <Sparkles size={15}/>Быстро</button>
        <button type="button" disabled={disabled} aria-pressed={h.dialog.open} onClick={() => h.dialog.setOpen(true)}>
          <MessageCircle size={15}/>Обсудить сцену</button>
      </div>
      <label>Режим обработки<select value={h.mode} disabled={disabled} onChange={e => h.setMode(e.target.value)}>
      <option value="adapt">Адаптация под модель</option>
      <option value="translate">Строгий перевод</option>
      <option value="improve">Улучшение · свет, ракурс и детали</option>
      <option value="creative">Свободная интерпретация</option>
      </select></label>
      <label>Художественный стиль<select value={h.art} disabled={disabled} onChange={e => h.setArt(e.target.value)}>
        {Object.entries(styles).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </select></label>
      {h.art === 'custom' && <label>Свой стиль<input maxLength={180} value={h.custom} disabled={disabled}
        placeholder="Например, акварель на фактурной бумаге" onChange={e => h.setCustom(e.target.value)}/></label>}
      <small className="muted">Степень творческой свободы задаёт режим обработки. Выбранный стиль имеет приоритет над стилем в тексте.</small>
      <AppearanceLibrary disabled={disabled} current={h.appearance} apply={h.setAppearance}/>
      <label>Внешность персонажа · необязательно<textarea rows={2} maxLength={800}
        value={h.appearance} disabled={disabled} placeholder="Постоянные черты для следующих сцен в этой сессии"
        onChange={e => h.setAppearance(e.target.value)}/></label>
      <label>Описание на русском языке<textarea rows={3} maxLength={4096} value={h.scene} disabled={disabled}
        placeholder="Например, домик среди заснеженных сосен на рассвете" onChange={e => h.setScene(e.target.value)}/></label>
      <div className="reference-actions">
        <button type="button" className="text-button" disabled={disabled || !h.scene.trim()}
          onClick={()=>save({...h.description,positive:'',negative:''})}>Сохранить описание</button>
        <small className="muted">{h.archive.enabled ? 'История включена · описания и промты сохраняются локально' :
          h.archive.enabled===false ? 'История отключена' : 'Проверяем историю…'} · Мои промты → История описаний</small>
      </div>
      {h.archive.error && <small role="alert">История недоступна. {h.archive.error}</small>}
      <ModelSelect value={h.model} set={name => { run.clear(); h.setModel(name); }} disabled={disabled} selected={selected}/>
      {h.dialog.open && <SceneDiscussion dialog={h.dialog} disabled={disabled} available={available} ask={h.ask}/>}
      {h.canWeight && <div>
        <label className="check"><input type="checkbox" checked={h.weights} disabled={disabled}
          onChange={e => h.setEmphasis(e.target.checked)}/>Усилить важные детали</label>
        <small className="muted">Теги SDXL · отметьте приоритет словом «обязательно». До трёх акцентов, например (blue dress:1.25).</small>
      </div>}
      {canNegate && <label className="check"><input type="checkbox" checked={h.negative} disabled={disabled}
        onChange={e => h.setNegative(e.target.checked)}/>Подготовить негативный промт</label>}
      {run.active && <small role="status">{run.result?.phase === 'comfy_stop' ? 'Останавливаем ComfyUI…'
        : run.result?.phase === 'waiting_vram' ? 'Проверяем свободную видеопамять…'
        : run.result?.phase === 'loading' ? 'Загружаем модель Ollama…' : h.asking ? 'Обсуждаем сцену…' : 'Готовим промт…'}</small>}
      {run.active ? <button type="button" className="button subtle" disabled={run.cancelling} onClick={() => void run.cancel()}>{run.cancelling ? 'Останавливаем…' : 'Остановить подготовку'}</button>
        : <button type="button" className="button subtle" disabled={disabled || !available || pending}
          onClick={() => h.start(canNegate)}><Sparkles size={16}/>{draft ? 'Подготовить заново' : 'Подготовить промт'}</button>}
      {run.error && <div role="alert" className="lab-alert">{run.error}</div>}
      {run.result?.status === 'cancelled' && <small>Подготовка остановлена. Описание сохранено.</small>}
      {!h.dialog.open && (h.dialog.candidate || !!h.dialog.message.trim()) && <small className="muted">
        В быстром режиме используется только основное описание. В обсуждении есть непринятые изменения.</small>}
      {h.dialog.open && !!h.dialog.message.trim() && !run.busy && <small className="muted">Отправьте уточнение или очистите его перед подготовкой промта.</small>}
      {h.versions.length > 1 && <label>Вариант промта<select disabled={disabled || pending} value={h.index}
        onChange={e => h.choose(Number(e.target.value))}>
        {h.versions.map((v, i) => <option key={v.number} value={i}>№ {v.number} · {v.draft.positive.slice(0, 52)}</option>)}
      </select></label>}
      {draft && h.stale && <div className="lab-draft">
        <b>Текст прошлого варианта</b>
        <p>{draft.positive}</p>
        {draft.negative && <p>{draft.negative}</p>}
        {h.canRestore && <button className="button subtle small" type="button"
          disabled={disabled} onClick={h.restore}>Вернуть вариант</button>}
      </div>}
      {draft && h.stale && <small className="lab-alert">Параметры изменились. Верните прежние настройки или подготовьте новый промт.
        {h.applied && <button className="text-button" type="button" disabled={disabled}
          onClick={() => h.setMode('original')}>Оставить перенесённый текст без перезапуска помощника</button>}</small>}
      {draft && !h.stale && !h.applied && <div className="lab-draft">
        <b>Предпросмотр</b>
        <small className="muted">Выбранный стиль · {h.art === 'custom' ? h.custom.trim() : styles[h.art]}</small>
        <p>{draft.positive}</p>
        {draft.negative && <><b>Исключить</b><p>{draft.negative}</p></>}
        <div className="reference-actions">
          <button type="button" className="button subtle small" disabled={disabled || pending}
            onClick={() => apply(draft)}>Перенести в поля промта</button>
          <EditDraft key={h.current.number} disabled={disabled || pending} draft={draft} save={h.remember}/>
        </div>
      </div>}
      {h.applied && !h.stale && <small role="status">Проверьте текст ниже. Вы можете изменить его перед генерацией.</small>}
      {(h.versions.length > 0 || h.dialog.history.length > 0) && <div className="reference-actions">
        <small className="muted">В этой сессии храним до 10 вариантов промта и 20 пар реплик.</small>
        <button type="button" disabled={disabled} className="text-button" onClick={h.reset}>Очистить историю</button>
      </div>}
    </div>}
  </>;
}

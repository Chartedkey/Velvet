import { useState } from 'react';
import { AppearanceLibrary } from './appearance';
import { Sparkles } from 'lucide-react';
import { ModelSelect, useRun } from './labTools';
import type { Run } from './labTools';

const styles: Record<string, string> = {
  auto: 'Авто · из описания', photo: 'Фотореализм', cinematic: 'Кинематографичный', anime: 'Аниме',
  digital: 'Цифровая иллюстрация', cartoon: 'Мультяшный', semi: 'Полуреализм', custom: 'Свой стиль',
};

type Draft = { positive: string; negative?: string };

export function usePrompt(refresh: () => void, profile: string, style: string, signature: string) {
  const [mode, setMode] = useState('original');
  const [art, setArt] = useState('auto');
  const [custom, setCustom] = useState('');
  const [appearance, setAppearance] = useState('');
  const customArt = art === 'custom' ? custom.trim() : '';
  const [scene, setScene] = useState('');
  const [model, setModel] = useState('');
  const [negative, setNegative] = useState(false);
  const [prepared, setPrepared] = useState('');
  const [applied, setApplied] = useState(false);
  const run = useRun<Run & { draft?: Draft }>(refresh);
  const fingerprint = JSON.stringify([mode, model, scene, profile, style, signature, negative, art, customArt, appearance]);
  function start(canNegate: boolean) {
    setApplied(false); setPrepared(fingerprint);
    void run.start('/lab/prompt', { scene, profile, model, mode, style, art, custom_art: customArt, appearance, negative: canNegate && negative });
  }
  const stale = prepared !== fingerprint;
  return { art, setArt, custom, setCustom, appearance, setAppearance, mode, setMode, scene, setScene, model, setModel, negative, setNegative, run, start,
    stale, applied, setApplied, ready: mode === 'original' || (applied && !stale) };
}

export function PromptHelper({ helper: h, disabled, selected, canNegate, apply }: {
  helper: ReturnType<typeof usePrompt>; disabled: boolean; selected?: string | null; canNegate: boolean;
  apply: (draft: Draft) => void;
}) {
  const { run } = h;
  const draft = run.result?.status === 'completed' ? run.result.draft : undefined;
  return <>
    <label className="check"><input type="checkbox" checked={h.mode !== 'original'} disabled={disabled}
      onChange={e => h.setMode(e.target.checked ? 'adapt' : 'original')}/>Помощник промтов</label>
    {h.mode !== 'original' && <div className="lab-helper">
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
      <ModelSelect value={h.model} set={h.setModel} disabled={disabled} selected={selected}/>
      {canNegate && <label className="check"><input type="checkbox" checked={h.negative} disabled={disabled}
        onChange={e => h.setNegative(e.target.checked)}/>Подготовить негативный промт</label>}
      {run.active && <small role="status">{run.result?.phase === 'comfy_stop' ? 'Останавливаем ComfyUI…'
        : run.result?.phase === 'waiting_vram' ? 'Проверяем свободную видеопамять…'
        : run.result?.phase === 'loading' ? 'Загружаем модель Ollama…' : 'Готовим промт…'}</small>}
      {run.active ? <button type="button" className="button subtle" onClick={() => void run.cancel()}>Остановить подготовку</button>
        : <button type="button" className="button subtle" disabled={disabled || !h.scene.trim() || !h.model || (h.art === 'custom' && !h.custom.trim())}
          onClick={() => h.start(canNegate)}><Sparkles size={16}/>{draft ? 'Подготовить заново' : 'Подготовить промт'}</button>}
      {run.error && <div role="alert" className="lab-alert">{run.error}</div>}
      {run.result?.status === 'cancelled' && <small>Подготовка остановлена. Описание сохранено.</small>}
      {draft && h.stale && <small className="lab-alert">Параметры изменились. Подготовьте новый вариант или перейдите к ручному вводу.
        {h.applied && <button className="text-button" type="button" disabled={disabled}
          onClick={() => h.setMode('original')}>Оставить перенесённый текст без перезапуска помощника</button>}</small>}
      {draft && !h.stale && !h.applied && <div className="lab-draft">
        <b>Предпросмотр</b>
        <small className="muted">Выбранный стиль · {h.art === 'custom' ? h.custom.trim() : styles[h.art]}</small>
        <p>{draft.positive}</p>
        {draft.negative && <><b>Исключить</b><p>{draft.negative}</p></>}
        <button type="button" className="button subtle small" disabled={disabled}
          onClick={() => apply(draft)}>Перенести в поля промта</button>
      </div>}
      {h.applied && !h.stale && <small role="status">Проверьте текст ниже. Вы можете изменить его перед генерацией.</small>}
    </div>}
  </>;
}

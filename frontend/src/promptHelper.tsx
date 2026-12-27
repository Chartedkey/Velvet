import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { ModelSelect, useRun } from './labTools';
import type { Run } from './labTools';

type Draft = { positive: string; negative?: string };

export function usePrompt(refresh: () => void, profile: string, style: string, signature: string) {
  const [mode, setMode] = useState('original');
  const [scene, setScene] = useState('');
  const [model, setModel] = useState('');
  const [negative, setNegative] = useState(false);
  const [prepared, setPrepared] = useState('');
  const [applied, setApplied] = useState(false);
  const run = useRun<Run & { draft?: Draft }>(refresh);
  const fingerprint = JSON.stringify([mode, model, scene, profile, style, signature, negative]);
  function start(canNegate: boolean) {
    setApplied(false); setPrepared(fingerprint);
    void run.start('/lab/prompt', { scene, profile, model, mode, style, negative: canNegate && negative });
  }
  const stale = prepared !== fingerprint;
  return { mode, setMode, scene, setScene, model, setModel, negative, setNegative, run, start,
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
      <option value="translate">Перевод на английский</option>
      <option value="improve">Улучшение · свет, ракурс и детали</option>
      </select></label>
      <label>Описание на русском языке<textarea rows={3} maxLength={4096} value={h.scene} disabled={disabled}
        placeholder="Например, домик среди заснеженных сосен на рассвете" onChange={e => h.setScene(e.target.value)}/></label>
      <ModelSelect value={h.model} set={h.setModel} disabled={disabled} selected={selected}/>
      {canNegate && <label className="check"><input type="checkbox" checked={h.negative} disabled={disabled}
        onChange={e => h.setNegative(e.target.checked)}/>Подготовить негативный промт</label>}
      {run.active && <small role="status">{run.result?.phase === 'comfy_stop' ? 'Останавливаем ComfyUI…'
        : run.result?.phase === 'waiting_vram' ? 'Проверяем свободную видеопамять…'
        : run.result?.phase === 'loading' ? 'Загружаем модель Ollama…' : 'Готовим промт…'}</small>}
      {run.active ? <button type="button" className="button subtle" onClick={() => void run.cancel()}>Остановить подготовку</button>
        : <button type="button" className="button subtle" disabled={disabled || !h.scene.trim() || !h.model}
          onClick={() => h.start(canNegate)}><Sparkles size={16}/>{draft ? 'Подготовить заново' : 'Подготовить промт'}</button>}
      {run.error && <div role="alert" className="lab-alert">{run.error}</div>}
      {run.result?.status === 'cancelled' && <small>Подготовка остановлена. Описание сохранено.</small>}
      {draft && h.stale && <small className="lab-alert">Параметры изменились. Подготовьте новый вариант или выберите ручной режим.</small>}
      {draft && !h.stale && !h.applied && <div className="lab-draft">
        <b>Предпросмотр</b><p>{draft.positive}</p>
        {draft.negative && <><b>Исключить</b><p>{draft.negative}</p></>}
        <button type="button" className="button subtle small" disabled={disabled}
          onClick={() => apply(draft)}>Перенести в поля промта</button>
      </div>}
      {h.applied && !h.stale && <small role="status">Проверьте текст ниже. Вы можете изменить его перед генерацией.</small>}
    </div>}
  </>;
}

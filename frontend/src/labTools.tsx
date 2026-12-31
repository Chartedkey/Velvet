import { useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { API, request } from './api';

export function OllamaMemory({ ram, disabled, save }: {
  ram?: boolean; disabled: boolean; save: (ram: boolean) => void;
}) {
  return <div className="lab-policy">
    <label>Память Ollama
      <select value={ram ? 'hybrid' : 'gpu'} disabled={disabled} onChange={e => save(e.target.value === 'hybrid')}>
        <option value="gpu">Только GPU</option>
        <option value="hybrid">GPU и RAM</option>
      </select>
    </label>
    <small className="muted">{ram
      ? 'Часть модели работает в оперативной памяти. Ответ может занять больше времени.'
      : 'Модель должна поместиться в видеопамять. Если места мало, выберите «GPU и RAM».'}
      {' '}Действует со следующего запроса во всех задачах Ollama, включая помощника и анализ фото. У ComfyUI отдельная настройка.</small>
  </div>;
}

export type Placement = { gpu_mib?:number; ram_mib?:number; tokens_s?:number; ttft_ms?:number };
export function ModelMemory({ metrics: m, timing }: { metrics?: Placement; timing?: boolean }) {
  if (m?.gpu_mib == null || m.ram_mib == null) return null;
  return <small className="muted">Модель по данным Ollama · GPU {m.gpu_mib} МиБ · RAM ≈ {m.ram_mib} МиБ
    {timing && m.ttft_ms != null && ' · Первый токен ' + m.ttft_ms + ' мс'}
    {m.tokens_s != null && ' · ' + m.tokens_s.toLocaleString('ru-RU') + ' ток/с'}</small>;
}

export type Policy = { mode: 'strict' | 'adaptive' | 'custom'; reserve: number; seconds: number };
const standard: Policy = { mode: 'adaptive', reserve: 1024, seconds: 2 };

export function ProtectionSettings({ policy = standard, disabled, save }: {
  policy?: Policy; disabled: boolean; save: (policy: Policy) => void;
}) {
  const change = (patch: Partial<Policy>) => save({ ...policy, ...patch });
  return <div className="lab-policy">
    <h3><ShieldCheck size={17}/> Защита видеопамяти · изображения</h3>
    <div className="form-grid">
      <label>Режим защиты<select value={policy.mode} disabled={disabled}
        onChange={e => change({ mode: e.target.value as Policy['mode'] })}>
        <option value="adaptive">Адаптивный</option><option value="strict">Строгий</option>
        <option value="custom">Пользовательский</option>
      </select></label>
      {policy.mode === 'custom' && <>
        <label>Резерв VRAM<select disabled={disabled} value={policy.reserve}
          onChange={e => change({ reserve: Number(e.target.value) })}>
          {[768, 1024, 1536].map(v => <option key={v} value={v}>{v} МиБ</option>)}
        </select></label>
        <label>Допустимая задержка<select disabled={disabled} value={policy.seconds}
          onChange={e => change({ seconds: Number(e.target.value) })}>
          {[1, 2, 3].map(v => <option key={v} value={v}>{v} с</option>)}
        </select></label>
      </>}
    </div>
    <small className="muted">{policy.mode === 'strict' ? 'Остановка при первом замере ниже 1024 МиБ.'
      : 'Остановка, если свободно меньше ' + (policy.mode === 'custom' ? policy.reserve : 1024)
        + ' МиБ непрерывно ' + (policy.mode === 'custom' ? policy.seconds : 2) + ' с. Ниже 512 МиБ — сразу.'}
      {' '}Резерв RAM — 8 ГиБ. При нехватке до 512 МиБ перед запуском повторяем проверку до 12 с.</small>
    {policy.mode === 'custom' && policy.reserve < 1024 && <small className="lab-alert">Меньший резерв повышает риск ошибки выделения памяти.</small>}
    {policy.mode !== 'adaptive' && <button className="text-button" disabled={disabled}
      onClick={() => save(standard)}>Восстановить адаптивную защиту</button>}
  </div>;
}

export type Run = { preflight?:{free:number;required:number;seconds:number}; retry?: string; status: string; phase: string; error?: string };

export function memoryWait(test:Run) {
  const wait=test.preflight;
  if(!wait) return 'Проверяем свободную видеопамять…';
  return 'Свободно '+wait.free+' из необходимых '+wait.required+' МиБ VRAM. Повторяем проверку ещё до '+wait.seconds+' с…';
}

export function useRun<T extends Run>(refresh: () => void) {
  const [active, setActive] = useState('');
  const [pending, setPending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<T>();
  const [error, setError] = useState('');
  const retained = useRef('');
  function forget() {
    const url = retained.current;
    retained.current = '';
    if (url) void request(url, 'DELETE').catch(() => {});
  }
  useEffect(() => forget, []);
  const onComplete = useRef<((result: T) => void) | undefined>(undefined);
  function clear() {
    if (pending || active) return;
    forget(); setError(''); setResult(undefined); onComplete.current = undefined;
  }
  async function start(url: string, body: unknown, complete?: (result: T) => void) {
    onComplete.current = complete;
    setPending(true); setCancelling(false); setError('');
    if (!retained.current) setResult(undefined);
    try {
      const job = await request<{ id: string }>(url, 'POST', body);
      forget(); setResult(undefined); setActive(job.id); refresh();
    } catch (e) { onComplete.current = undefined; setError((e as Error).message); } finally { setPending(false); }
  }
  async function cancel() {
    if (!active || cancelling) return;
    setCancelling(true);
    try { await request('/lab/jobs/' + active + '/cancel', 'POST', undefined, AbortSignal.timeout(6000)); }
    catch (e) { setCancelling(false); setError((e as Error).message); }
  }
  useEffect(() => {
    if (!active) return;
    let closed = false;
    const url = '/lab/jobs/' + active;
    const stream = new EventSource(API + url + '/events');
    let timer: number;
    let revision = 0;
    let checking = false;
    let failures = 0;
    function close() {
      closed = true; window.clearTimeout(timer); stream.close();
    }
    function scheduleCheck() {
      window.clearTimeout(timer);
      timer = window.setTimeout(check, 3000);
    }
    // A stream may stay open without delivering the last event. Read the same job, never resubmit.
    async function check() {
      if (closed || checking) return;
      checking = true;
      const at = revision;
      try {
        const test = await request<T>(url, 'GET', undefined, AbortSignal.timeout(6000));
        if (!closed && at === revision) accept(test);
      } catch {
        if (closed || at !== revision || ++failures < 2) return;
        close(); onComplete.current = undefined; setActive(''); setError('Нет связи. Проверьте очередь в «Обзоре».');
      } finally { checking = false; if (!closed && at === revision) scheduleCheck(); }
    }
    function accept(test: T) {
      if (closed) return;
      revision++; failures = 0;
      setResult(test);
      if (['queued', 'running'].includes(test.status)) { scheduleCheck(); return; }
      close(); setActive(''); refresh();
      const complete = onComplete.current;
      onComplete.current = undefined;
      if (test.status === 'completed') complete?.(test);
      if (test.error) setError(test.error);
      if (test.retry === active && test.status === 'failed') retained.current = url;
      else void request(url, 'DELETE').catch(() => {});
    }
    stream.onmessage = event => accept(JSON.parse(event.data));
    stream.onerror = () => void check();
    scheduleCheck();
    return close;
  }, [active]);
  return { active, pending, cancelling, busy: pending || !!active, start, cancel, result, error, clear };
}

export function ModelSelect({ value, set, disabled, selected, maxModelMiB, catalog }: {
  catalog?: (names: string[]) => void;
  maxModelMiB?: number;
  value: string; set: (value: string) => void; disabled: boolean; selected?: string | null;
}) {
  const [models, setModels] = useState<{name: string; bytes?: number | null}[]>(value ? [{name: value}] : []);
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState('');
  async function load() {
    setLoading(true); setIssue(''); catalog?.([]);
    try {
      const data = await request<{ catalog: { models: typeof models } }>('/engines/ollama/models', 'POST');
      const items = data.catalog.models;
      setModels(items);
      const names = items.filter(m => m.bytes !== null && m.bytes !== 0).map(m => m.name);
      catalog?.(names);
      // Never replace a missing selection with another model when the server or catalog changes.
      const preferred = value || selected;
      const next = preferred && names.includes(preferred) ? preferred : !value && names.length === 1 ? names[0] : '';
      set(next);
      if (!items.length) setIssue('Локальные модели не найдены.');
      else if (value && !items.some(m => m.name === value)) setIssue('Прежней модели больше нет в списке Ollama. Выберите другую модель.');
      else if (names.length !== items.length) setIssue('Ollama не подтвердила размер некоторых моделей. Проверьте загрузку и обновите список.');
    } catch (e) { setIssue((e as Error).message); } finally { setLoading(false); }
  }
  return <div>
    <div className="lab-picker"><label>Локальная модель Ollama<select disabled={disabled || loading || !models.length} value={value}
      onChange={e => { setIssue(''); set(e.target.value); }}><option value="">Выберите модель</option>
      {models.map(({name, bytes}) => <option key={name} value={name} disabled={bytes === 0 || bytes === null}>
        {name}{!bytes ? ' · размер неизвестен' :
          maxModelMiB!==undefined?(Math.ceil(bytes/1048576)<=maxModelMiB?' · по оценке помещается':' · мало VRAM'):''}
      </option>)}</select></label>
      <button className="button subtle small" type="button" disabled={disabled || loading}
        onClick={() => void load()}><RefreshCw size={14}/>{loading ? 'Поиск…' : 'Обновить список'}</button>
    </div>
    {issue && <small role="alert">{issue}</small>}
  </div>;
}

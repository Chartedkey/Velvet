import { useEffect, useState } from 'react';
import { request } from './api';
import { OllamaMemory, ProtectionSettings } from './labTools';
import { OllamaImport } from './ollamaImport';
import { ModelList } from './engineModels';
import type { Catalog, Preferences } from './engineModels';

type Kind = 'ollama' | 'comfyui';
type Action = 'import' | 'install' | 'attach' | 'discover' | 'open' | 'probe' | 'start' | 'restart' | 'stop' | 'models' | 'scan';
interface Engine {
  path: string | null;
  target: string;
  version: string | null;
  endpoint: string;
  models_path?: string;
  owned: boolean;
  status: 'connected' | 'missing' | 'detected' | 'unconfigured';
}
interface Operation { kind: Kind; action: Action; cancellable: boolean; processed?:number; total?:number }
type EngineStatus = { enabled: false } | { enabled: true; preferences: Preferences; engines: Record<Kind, Engine>; operation: Operation | null };
const names = { ollama: 'Ollama', comfyui: 'ComfyUI' } as const;
const labels = {
  connected: 'Подключён', missing: 'Файлы недоступны', detected: 'Найдена установка', unconfigured: 'Не подключён',
} as const;

export function EngineSettings() {
  const [status, setStatus] = useState<EngineStatus>();
  const [pending, setPending] = useState<Pick<Operation, 'kind' | 'action'> | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [probes, setProbes] = useState<Partial<Record<Kind, { version?: string; error?: string }>>>({});
  const [catalogs, setCatalogs] = useState<Partial<Record<Kind, Catalog>>>({});
  const [saving, setSaving] = useState(false);
  const operation = status?.enabled ? status.operation : null;
  const polling = Boolean(pending || operation);

  useEffect(() => {
    let mounted = true;
    function refresh() {
      void request<EngineStatus>('/engines').then(result => { if (mounted) setStatus(result); })
        .catch(issue => { if (mounted) setError(issue.message); });
    }
    refresh();
    const timer = polling ? window.setInterval(refresh, 900) : undefined;
    return () => { mounted = false; window.clearInterval(timer); };
  }, [polling]);

  async function save(change: Partial<Preferences>) {
    if (!status?.enabled) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const preferences = await request<Preferences>('/engines/preferences', 'POST', { ...status.preferences, ...change });
      setStatus({ ...status, preferences });
      setNotice('Настройки движков сохранены.');
    } catch (issue) { setError((issue as Error).message); }
    finally { setSaving(false); }
  }

  async function run(kind: Kind, action: Action) {
    if (['stop', 'restart'].includes(action) &&
      !window.confirm('Завершить процесс ' + names[kind] + ', запущенный Velvet? Убедитесь, что он не занят в другом приложении.')) return;
    if (action !== 'open' && action !== 'probe') setCatalogs(previous => ({ ...previous, [kind]: undefined }));
    setPending({ kind, action }); setNotice(''); setError(''); setCancelling(false);
    if (action !== 'open' && action !== 'scan') setProbes(previous => ({ ...previous, [kind]: undefined }));
    try {
      const result = await request<{ message?: string; version?: string; catalog?: Catalog }>(`/engines/${kind}/${action}`, 'POST');
      if (result.catalog) setCatalogs(previous => ({ ...previous, [kind]: result.catalog }));
      if (result.message) setNotice(result.message);
      if (result.version) setProbes(previous => ({ ...previous, [kind]: { version: result.version } }));
    } catch (issue) {
      const message = (issue as Error).message;
      if (action === 'probe') setProbes(previous => ({ ...previous, [kind]: { error: message } }));
      else setError(message);
    } finally {
      try { setStatus(await request<EngineStatus>('/engines')); }
      catch (issue) { setError((issue as Error).message); }
      setPending(null);
      setCancelling(false);
    }
  }

  async function cancelImport() {
    setCancelling(true);
    try { await request('/engines/cancel', 'POST'); }
    catch (issue) { setError((issue as Error).message); }
    finally { setCancelling(false); }
  }

  const active = pending || operation;
  const disabled = Boolean(active || saving);
  return <section className="surface form-section" aria-labelledby="engine-setup-title">
    <h2 id="engine-setup-title">Управление движками</h2>
    {!status && !error && <p className="muted" role="status">Проверяем расположение движков…</p>}
    {status?.enabled === false && <p className="muted">Установка и подключение движков доступны в установленном Velvet для Windows.</p>}
    {status?.enabled && <>
      <p className="muted">Для Студии сохраните модель в разделе «Тестирование ИИ → Изображения». Просмотр моделей не запускает генерацию.</p>
      {status.preferences && <OllamaMemory ram={status.preferences.ollama_ram} disabled={disabled}
        save={ollama_ram => void save({ ollama_ram })}/>}
      {status.preferences && <ProtectionSettings policy={status.preferences.protection} disabled={disabled}
        save={protection => void save({ protection })}/>}
      {status.preferences && <div>
        <label className="check"><input type="checkbox" checked={status.preferences.auto_start} disabled={disabled}
          onChange={event => void save({ auto_start: event.target.checked })} />Запускать подключённый движок для списка моделей и тестов</label>
        <label className="check"><input type="checkbox" disabled={disabled || !status.preferences.auto_start}
          checked={status.preferences.auto_start && (status.preferences.stop_comfy_for_prompt ?? true)}
          onChange={event => void save({ stop_comfy_for_prompt: event.target.checked })} />Останавливать ComfyUI перед подготовкой промта</label>
        <p className="muted fine">Velvet останавливает только свой ComfyUI с пустой очередью. При создании изображения
          движок запустится снова. Для переключения нужен автозапуск.</p>
        <label className="check"><input type="checkbox" checked={status.preferences.stop_on_exit}
          disabled={disabled || Object.values(status.engines).some(row => row.owned)}
          onChange={event => void save({ stop_on_exit: event.target.checked })} />При выходе останавливать движки, запущенные Velvet</label>
        <p className="muted fine">Внешние процессы остаются под вашим управлением. Для изменения режима выхода сначала остановите движки Velvet.</p>
      </div>}
      {(Object.keys(names) as Kind[]).map(kind => {
        const engine = status.engines[kind];
        const probe = probes[kind];
        const catalog = catalogs[kind];
        return <div className="engine-card" key={kind} aria-label={names[kind]} role="group">
          <div className="section-title"><h3>{names[kind]}</h3><span className="muted">{labels[engine.status]}</span></div>
          {status.preferences && <div className="actions">
            <button className="button primary small" disabled={disabled || engine.owned || engine.status !== 'connected'}
              onClick={() => void run(kind, 'start')}>Запустить</button>
            <button className="button subtle small" disabled={disabled || !engine.owned}
              onClick={() => void run(kind, 'stop')}>Остановить</button>
            <button className="button subtle small" disabled={disabled || !engine.owned}
              onClick={() => void run(kind, 'restart')}>Перезапустить</button>
            <span className="fine muted">{engine.owned ? 'Запущен Velvet' : probe?.version ? 'Внешний сервер' : ''}</span>
          </div>}
          <dl className="diagnostics storage-paths">
            <dt>Каталог</dt><dd>{engine.path ?? engine.target}</dd>
            {engine.models_path && <><dt>Модели Velvet</dt><dd>{engine.models_path}</dd></>}
            <dt>Версия установки</dt><dd>{engine.version ?? (engine.status === 'connected' ? 'Нет данных в метаданных установки' : '—')}</dd>
            <dt>Локальный API</dt><dd>{engine.endpoint}</dd>
          </dl>
          <p className="muted fine">{kind === 'ollama'
            ? 'Подключение задаёт OLLAMA_MODELS для пользователя Windows. Ollama потребуется перезапустить.'
            : 'Подключение добавляет общую библиотеку в extra_model_paths.yaml и сохраняет копию исходного файла.'}</p>
          {probe?.version && <p role="status">API доступен · версия сервера {probe.version}</p>}
          {probe?.error && <p className="error" role="alert">{probe.error}</p>}
          <div className="actions">
            <button className="button primary small" disabled={disabled || ['connected', 'detected'].includes(engine.status)}
              onClick={() => void run(kind, 'install')}>{kind === 'ollama' ? 'Выбрать OllamaSetup.exe' : 'Выбрать архив .7z'}</button>
            <button className="button subtle small" disabled={disabled || engine.owned} onClick={() => void run(kind, 'attach')}>Указать папку</button>
            {engine.status === 'detected' && <button className="button subtle small" disabled={disabled}
              onClick={() => void run(kind, 'discover')}>Подключить найденный</button>}
            <button className="button subtle small" disabled={disabled} onClick={() => void run(kind, 'probe')}>Проверить API</button>
            <button className="button subtle small" disabled={disabled || engine.status === 'missing'}
              onClick={() => void run(kind, 'open')}>Открыть папку</button>
          </div>
          {status.preferences && <>
            <div className="actions">
              <button className="button subtle small" disabled={disabled}
                onClick={() => void run(kind, 'models')}>{catalog ? 'Обновить список моделей' : 'Показать модели'}</button>
              {kind === 'comfyui' && <button className="button subtle small" disabled={disabled}
                onClick={() => void run(kind, 'scan')}>Проверить папки без запуска</button>}
            </div>
            {kind === 'ollama' && <OllamaImport disabled={disabled}
              progress={operation?.total ? (operation.processed ?? 0)/operation.total : undefined}
              setPending={start=>{setPending(start?{kind,action:'import'}:null); setCancelling(false); setNotice(''); setError('');}}
              refresh={async ()=>{
                setCatalogs(prev=>({...prev,ollama:undefined}));
                try {
                  const {catalog} = await request<{catalog:Catalog}>('/engines/ollama/models','POST');
                  setCatalogs(prev=>({...prev,ollama:catalog}));
                  return 'models' in catalog ? catalog.models.map(m=>m.name) : [];
                } catch (e) {setError((e as Error).message); return [];}
              }}/>}
            {kind === 'ollama' && !catalog && status.preferences.selection &&
              <p className="muted fine">Для теста выбрана {status.preferences.selection}</p>}
            {catalog && <ModelList catalog={catalog} selected={status.preferences.selection}
              disabled={disabled} select={selection => void save({ selection })} />}
          </>}
        </div>;
      })}
      {active && <p role="status">{active.action === 'install' ? 'Установка или импорт'
        : ['start', 'restart', 'models'].includes(active.action) ? 'Ожидаем локальный API, до 90 с' : 'Выполняется операция'} · {names[active.kind]}…</p>}
      {operation?.cancellable && <button className="button subtle small" disabled={cancelling}
        onClick={() => void cancelImport()}>Отменить импорт</button>}
      {notice && <p role="status">{notice}</p>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

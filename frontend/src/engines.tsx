import { useEffect, useState } from 'react';
import { request } from './api';

type Kind = 'ollama' | 'comfyui';
type Action = 'install' | 'attach' | 'discover' | 'open' | 'probe';
interface Engine {
  path: string | null;
  target: string;
  version: string | null;
  endpoint: string;
  status: 'connected' | 'missing' | 'detected' | 'unconfigured';
}
interface Operation { kind: Kind; action: Action; cancellable: boolean }
type EngineStatus = { enabled: false } | { enabled: true; engines: Record<Kind, Engine>; operation: Operation | null };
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

  async function run(kind: Kind, action: Action) {
    setPending({ kind, action }); setNotice(''); setError(''); setCancelling(false);
    if (action !== 'open') setProbes(previous => ({ ...previous, [kind]: undefined }));
    try {
      const result = await request<{ message?: string; version?: string }>(`/engines/${kind}/${action}`, 'POST');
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
  return <section className="surface form-section" aria-labelledby="engine-setup-title">
    <h2 id="engine-setup-title">Управление движками</h2>
    {!status && !error && <p className="muted" role="status">Проверяем расположение движков…</p>}
    {status?.enabled === false && <p className="muted">Установка и подключение движков доступны в установленном Velvet для Windows.</p>}
    {status?.enabled && <>
      <p className="muted">Чат и студия работают в деморежиме. Подключение движка подготавливает локальные файлы и проверяет API.</p>
      {(Object.keys(names) as Kind[]).map(kind => {
        const engine = status.engines[kind];
        const probe = probes[kind];
        return <div className="engine-card" key={kind} aria-label={names[kind]} role="group">
          <div className="section-title"><h3>{names[kind]}</h3><span className="muted">{labels[engine.status]}</span></div>
          <dl className="diagnostics storage-paths">
            <dt>Каталог</dt><dd>{engine.path ?? engine.target}</dd>
            <dt>Версия установки</dt><dd>{engine.version ?? (engine.status === 'connected' ? 'Нет данных в метаданных установки' : '—')}</dd>
            <dt>Локальный API</dt><dd>{engine.endpoint}</dd>
          </dl>
          <p className="muted fine">{kind === 'ollama'
            ? 'Подключение задаёт OLLAMA_MODELS для пользователя Windows. Ollama потребуется перезапустить.'
            : 'Подключение добавляет общую библиотеку в extra_model_paths.yaml и сохраняет копию исходного файла.'}</p>
          {probe?.version && <p role="status">API доступен · версия сервера {probe.version}</p>}
          {probe?.error && <p className="error" role="alert">{probe.error}</p>}
          <div className="actions">
            <button className="button primary small" disabled={!!active || ['connected', 'detected'].includes(engine.status)}
              onClick={() => void run(kind, 'install')}>{kind === 'ollama' ? 'Выбрать OllamaSetup.exe' : 'Выбрать архив .7z'}</button>
            <button className="button subtle small" disabled={!!active} onClick={() => void run(kind, 'attach')}>Указать папку</button>
            {engine.status === 'detected' && <button className="button subtle small" disabled={!!active}
              onClick={() => void run(kind, 'discover')}>Подключить найденный</button>}
            <button className="button subtle small" disabled={!!active} onClick={() => void run(kind, 'probe')}>Проверить API</button>
            <button className="button subtle small" disabled={!!active || engine.status === 'missing'}
              onClick={() => void run(kind, 'open')}>Открыть папку</button>
          </div>
        </div>;
      })}
      {active && <p role="status">{active.action === 'install' ? 'Установка или импорт' : 'Выполняется операция'} · {names[active.kind]}…</p>}
      {operation?.cancellable && <button className="button subtle small" disabled={cancelling}
        onClick={() => void cancelImport()}>Отменить импорт</button>}
      {notice && <p role="status">{notice}</p>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

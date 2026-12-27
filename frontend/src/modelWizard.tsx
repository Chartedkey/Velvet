import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FolderOpen, Plus, RefreshCw, X } from 'lucide-react';
import { request } from './api';
import type { Config } from './imageLab';

const folders = ['Checkpoints', 'Diffusion_Models'];
const families: Record<string, string> = { illustrious: 'SDXL', anima: 'Anima', moss: 'MOSS-Image', krea2: 'Krea 2', unknown: 'Семейство не распознано' };
const states = { match: 'Структура подходит', missing: 'Файл не найден', invalid: 'Проверьте формат и полноту файла',
  unknown: 'Структура не распознана', mismatch: 'Компонент другого типа или семейства' };
type Part = { slot: 'text_encoder' | 'vae'; directory: string; selected: string; status: keyof typeof states;
  url: string; expected: string; bytes: number; incomplete: boolean };
type Selection = { directory: string; name: string; profile?: string; text_encoder?: string; vae?: string };
type Inspection = {
  family: string; profile: string; choices: string[]; types: string[]; bytes: number; ready: boolean; confirm: boolean;
  parts: Part[]; embedded: { name: string; found: boolean }[];
  capacity?: { free: number | null; gpu: number; offload: number; ram: number; ram_free: number; advice: string };
};
const size = (n: number) => n >= 2**30 ? (n / 2**30).toFixed(2) + ' ГиБ' : Math.ceil(n / 2**20) + ' МиБ';
const files = (config: Config, folder: string) => config.groups.find(g => g.directory === folder)?.files
  .filter(f => /\.safetensors$/i.test(f.name)).map(f => f.name) || [];

function Source({part}: {part: Part}) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  return <>
    <small>Пример из комплекта модели на Hugging Face · {part.expected} · {size(part.bytes)}<br/>
      Папка назначения · Models/{part.directory}</small>
    <div><button className="button small subtle" onClick={async () => {
      try { await navigator.clipboard.writeText(part.url); setCopied(true); }
      catch { setManual(true); }
    }}>{copied ? <><Check size={14}/>Ссылка скопирована</> : <><Copy size={14}/>Скопировать ссылку</>}</button></div>
    {manual && <input aria-label="Ссылка на файл" readOnly value={part.url} onFocus={e => e.target.select()}/>}
  </>;
}

export function ModelWizard({initial, close, apply}: {
  initial: Config; close: () => void;
  apply: (data: Config, profile: string, components: Record<string, string>, conserve: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState(initial);
  const [choice, setChoice] = useState<Selection>();
  const [result, setResult] = useState<Inspection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [conserve, setConserve] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  async function check(next?: Selection, refresh = false) {
    setChoice(next); setBusy(true); setError(''); setConfirmed(false); setConserve(false);
    try {
      if (refresh) setConfig(await request<Config>('/lab/images'));
      setResult(next ? await request<Inspection>('/lab/models/inspect', 'POST', next) : undefined);
    } catch (e) { setResult(undefined); setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const main = choice && { directory: choice.directory, name: choice.name };
  const profile = result && config.profiles[result.profile];
  const params = profile?.defaults;
  const memory = result?.capacity;
  const optional = config.face_files || [];
  const options = folders.flatMap(directory => files(config, directory).map(name => ({directory, name})));
  return <dialog ref={dialog} className="surface prompt-library model-wizard" aria-labelledby="model-title" onCancel={close}>
    <div className="lab-options">
      <header><h2 id="model-title"><Plus size={18}/>Добавить модель</h2>
        <button className="icon-btn" aria-label="Закрыть" onClick={close}><X size={18}/></button></header>
      <small className="muted">Поместите файл .safetensors в Models/Checkpoints для SDXL или в Models/Diffusion_Models для Anima, MOSS и Krea 2. Velvet прочитает заголовок локально, без запуска движка.</small>
      <div className="reference-actions">
        <button className="button subtle small" disabled={busy} onClick={() => void request('/storage/open/models', 'POST').catch(e => setError(e.message))}>
          <FolderOpen size={15}/>Открыть Models</button>
        <button className="button subtle small" disabled={busy} onClick={() => void check(choice, true)}>
          <RefreshCw size={15}/>Проверить повторно</button>
      </div>
      <label>Основной файл<select disabled={busy} value={main ? JSON.stringify(main) : ''} onChange={e => void check(JSON.parse(e.target.value))}>
        <option value="" disabled>{options.length ? 'Выберите модель на диске' : 'Нет файлов · обновите после копирования'}</option>
        {folders.map(folder => <optgroup key={folder} label={folder}>
          {options.filter(o => o.directory === folder).map(o => <option key={o.name} value={JSON.stringify(o)}>{o.name}
            {Object.values(config.models).some(m => m.components[folder === 'Checkpoints' ? 'checkpoint' : 'diffusion_model'] === o.name) && ' · уже настроена'}</option>)}
        </optgroup>)}
      </select></label>
      {config.groups.some(g => folders.includes(g.directory) && g.incomplete) && <small>Не все папки удалось проверить.</small>}
      {busy && <small role="status">Проверяем файлы…</small>}
      {error && <div role="alert" className="lab-alert">{error}</div>}
      {result && main && !busy && <>
        <div className="model-summary">
          <strong>{families[result.family]} · {size(result.bytes)}</strong>
          <small>{main.directory === 'Checkpoints' ? 'Checkpoint' : 'Модель диффузии'} · Типы тензоров · {result.types.join(', ')}</small>
          <small className="muted">{result.family === 'unknown' ? 'Выберите профиль по инструкции автора.' :
            'Семейство определено по именам и структуре тензоров.'}
            {result.family === 'krea2' && ' У Raw и Turbo одинаковые признаки. Сверьте вариант с описанием модели.'}</small>
        </div>
        {(result.family === 'unknown' || result.choices.length > 1) &&
          <label>Уточните профиль<select value={result.profile} onChange={e => void check({...main, profile: e.target.value})}>
            <option value="" disabled>Выберите вариант</option>
            {result.choices.map(id => <option key={id} value={id}>{config.profiles[id].label}</option>)}
          </select></label>}
        {!!result.embedded.length && <div className="model-summary">
          <strong>Встроенные компоненты</strong>
          {result.embedded.map(p => <small key={p.name}>{p.name} · {p.found ? 'найден' : 'не найден'}</small>)}
          {!result.ready && <small>Для этого профиля нужен полный checkpoint с обоими энкодерами текста и VAE для декодирования изображения.</small>}
          {!!optional.length && <details className="lab-tuning"><summary>Дополнения для лица · необязательно</summary>
            {optional.map(f => <small key={f.name}>{f.name} · {f.ok ? 'найден' : 'не найден'}{f.optional && ' · для Plus Face'}</small>)}
            <small>Инструкции доступны в разделе «Добавить референс → Лицо».</small>
          </details>}
        </div>}
        {result.parts.map(part => {
          const list = files(config, part.directory);
          return <div key={part.slot} className="model-summary">
            <label>{part.slot === 'vae' ? 'VAE · превращает результат в изображение' : 'Энкодер · передаёт модели смысл текста'}
              <select value={part.selected} onChange={e => void check({...choice!, [part.slot]:e.target.value})}>
                <option value="">Подобрать по имени файла</option>
                {part.selected && !list.includes(part.selected) && <option disabled value={part.selected}>{part.selected}</option>}
                {list.map(name => <option key={name}>{name}</option>)}
              </select>
            </label>
            <small className={part.status === 'match' ? 'model-ok' : 'model-warning'}>{states[part.status]}{part.incomplete && ' · часть папок недоступна'}</small>
            {part.status !== 'match' && <Source key={part.url} part={part}/>}
          </div>;
        })}
        {profile && params && memory && <div className="model-summary">
          <strong>Стартовые настройки · {profile.label}</strong>
          <small>{params.width} × {params.height} · {params.steps} шагов · {params.sampler} · {params.scheduler}
            {params.cfg != null && ' · CFG ' + params.cfg}{params.clip_skip != null && ' · CLIP ' + params.clip_skip}
            {' · '}{profile.style === 'tags' ? 'теги' : 'связное описание'}</small>
          <small>Свободно · VRAM {memory.free == null ? 'нет данных' : size(memory.free * 2**20)} · RAM {size(memory.ram_free * 2**20)}</small>
          <small className="muted">Оценка с резервом без референса · VRAM {size(memory.gpu * 2**20)} или {size(memory.offload * 2**20)} в режиме экономии · RAM {size(memory.ram * 2**20)}. Пик уточнит тест.</small>
          <small>{memory.advice}</small>
          <label className="check"><input type="checkbox" checked={conserve} onChange={e => setConserve(e.target.checked)}/>Экономия VRAM · разрешить RAM</label>
        </div>}
        {result.ready && result.confirm && <label className="check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>
          Подтверждаю выбор нераспознанных файлов по инструкции автора</label>}
        {result.ready && <small className="muted">Откроется новая конфигурация с параметрами профиля и случайным Seed. Тексты сохранятся. При смене профиля референс сбросится. Сохранение и запуск выполняются отдельно.</small>}
        <button className="button primary" disabled={!result.ready || (result.confirm && !confirmed)} onClick={() => apply(config, result.profile, {
          [main.directory === 'Checkpoints' ? 'checkpoint' : 'diffusion_model']: main.name,
          ...Object.fromEntries(result.parts.map(p => [p.slot, p.selected])),
        }, conserve)}>Подставить настройки</button>
      </>}
    </div>
  </dialog>;
}

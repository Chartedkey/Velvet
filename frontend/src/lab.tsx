import { DiscussPhoto } from './reactions';
import type { Restore } from './gallery';
import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowUp, Check, Copy, Cpu, Database, FlaskConical, Gauge, HardDrive, RefreshCw, SlidersHorizontal, Square, Trash2 } from 'lucide-react';
import { Performance, RunStats } from './performance';
import type { Reading } from './performance';
import { Comparison } from './comparison';
import { ModelNote } from './modelNote';
import { ImageLab } from './imageLab';
import { API, request } from './api';
import { OllamaMemory } from './labTools';
import type { Preferences } from './engineModels';

type Snapshot = {
  enabled: true; preferences: Preferences; state: 'idle' | 'running' | 'releasing' | 'blocked';
  gpu: { source: string; name?: string; free?: number; total?: number; uuid?: string;
    load?: number; temperature?: number; driver?: string; cuda_driver?: string };
  temperatures?: { cpu?: number; hotspot?: number; vram?: number; vram_source?: 'NVML' | 'HWiNFO' };
  ram_total: number; ram_free: number; cpu: number; disk_free: number | null;
  resident: string | null; loaded: boolean | null; vram_reserve: number; ram_reserve: number;
  owned: { ollama: boolean; comfyui: boolean }; queue: { id: string; phase: string }[];
};
type Status = Snapshot | { enabled: false };
type Metrics = Partial<Record<'ttft_ms' | 'total_ms' | 'load_ms' | 'tokens' | 'prompt_tokens' | 'tokens_s' |
  'peak_vram' | 'peak_ram' | 'gpu_mib' | 'ram_mib' | 'model_mib' | 'queue_ms' | 'estimated_mib', number>> & { limited?: boolean; continuations?:number; stop_reason?:'stop'|'repeat'|'capacity'|'limit'|'unknown' };
type Result = { status: string; phase: string; text: string; metrics: Metrics; error?: string };
type Turn = { role: 'user' | 'assistant'; content: string };
type Model = { name: string; quantization: string | null; bytes: number | null };
const phases: Record<string, string> = { reaction: 'Обсуждение фото', comparison: 'Сравнение моделей', benchmark: 'Серия тестов', idle: 'Готово', starting: 'Запуск', comfy_start: 'Запуск ComfyUI', comfy_stop: 'Остановка ComfyUI', waiting_vram: 'Проверка видеопамяти', rendering: 'Генерация изображения', saving: 'Сохранение', running: 'Тест выполняется',
  checking: 'Проверка модели и памяти', queued: 'В очереди', loading: 'Загрузка модели', generating: 'Генерация',
  releasing: 'Освобождение памяти', blocked: 'Нужна проверка', cancelled: 'Остановлено', failed: 'Ошибка', completed: 'Готово' };
const defaults = { temperature: 0.7, top_p: 0.9, top_k: 40, repeat_penalty: 1.1, num_ctx: 4096, num_predict: 1024 };
const fields = [
  ['temperature', 'Температура', 0, 2, 0.05, 'Чем выше значение, тем разнообразнее ответ.'],
  ['top_p', 'Top P', 0.01, 1, 0.01, 'Суммарная вероятность группы выбираемых токенов.'],
  ['top_k', 'Top K', 1, 200, 1, 'Сколько вариантов следующего токена учитывать.'],
  ['repeat_penalty', 'Штраф за повтор', 0.1, 2, 0.05, 'Значения выше 1 снижают вероятность повторов.'],
  ['num_ctx', 'Контекст', 512, 16384, 1, 'Общее окно в токенах. Большие значения требуют больше памяти.'],
  ['num_predict', 'Лимит ответа', 1, 4096, 1, 'Максимум токенов ответа, включая размышления.'],
] as const;
const times = [[0, 'Сразу выгружать'], [120, '2 минуты'], [300, '5 минут'], [600, '10 минут'],
  [900, '15 минут'], [1800, '30 минут'], [-1, 'До выхода из Velvet']] as const;
const gib = (n?: number | null) => n == null ? '—' : (n / 1024).toFixed(1) + ' ГиБ';
const value = (n?: number, suffix = '') => n == null ? '—' : n.toLocaleString('ru-RU') + suffix;

export function useLab(ready: boolean, visible: boolean) {
  const [snapshot, setSnapshot] = useState<Status>();
  const [issue, setIssue] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    let timer: number;
    async function poll() {
      let delay = 4000;
      try {
        const data = await request<Status>('/lab');
        if (stopped) return;
        setSnapshot(data);
        setIssue('');
        if (!data.enabled || (!visible && !data.preferences.monitor)) return;
        delay = data.state === 'idle' ? 2500 : 1000;
      } catch (e) {
        if (stopped) return;
        setIssue((e as Error).message);
        setSnapshot(old => old?.enabled
          ? { ...old, temperatures: undefined, gpu: { ...old.gpu, temperature: undefined } }
          : old);
      }
      if (!stopped) timer = window.setTimeout(poll, delay);
    }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [ready, visible, revision]);
  return { snapshot, issue, refresh };
}

type Lab = ReturnType<typeof useLab>;

export function MonitorPanel({ lab, open }: { lab: Lab; open: () => void }) {
  const s = lab.snapshot;
  if (!s?.enabled || !s.preferences.monitor) return null;
  const t = s.temperatures;
  return <button className="lab-monitor" onClick={open} aria-label="Открыть монитор ресурсов">
    <span><Activity size={14} />GPU <b>{value(s.gpu.load, '%')} · {value(s.gpu.temperature, ' °C')}</b></span>
    <span title="Самая горячая точка на кристалле GPU">Hot Spot <b>{value(t?.hotspot, ' °C')}</b></span>
    <span>VRAM <b>{s.gpu.total && s.gpu.free != null ? gib(s.gpu.total - s.gpu.free) : '—'} · {value(t?.vram, ' °C')}</b></span>
    <span>CPU <b>{value(Math.round(s.cpu), '%')} · {value(t?.cpu, ' °C')}</b></span>
    <span>RAM <b>{gib(s.ram_total - s.ram_free)}</b></span>
    <small>{lab.issue ? 'Нет связи' : s.loaded ? s.resident : phases[s.state]}</small>
  </button>;
}

function Capacity({ title, free, total }: { title: string; free?: number; total?: number }) {
  const used = total && free != null ? total - free : undefined;
  return <div className="lab-capacity">
    <div>{title}<b>{used == null ? 'Нет данных' : gib(used) + ' / ' + gib(total)}</b></div>
    <meter min={0} max={total || 1} value={used ?? 0} aria-label={title} />
    <small className="muted">Свободно {gib(free)}</small>
  </div>;
}

function Overview({ s, update, busy, recover, cancel }: { s: Snapshot; busy: boolean;
  update: (p: Partial<Preferences>) => void; recover: () => void; cancel: (key: string) => void }) {
  return <div className="lab-overview">
    <section className="surface form-section">
      <h2><Cpu size={18} /> {s.gpu.name || 'Видеокарта недоступна'}</h2>
      <Capacity title="Видеопамять" total={s.gpu.total} free={s.gpu.free} />
      <Capacity title="Оперативная память" total={s.ram_total} free={s.ram_free} />
      <dl className="lab-details">
        <dt>Загрузка GPU · CPU</dt><dd>{value(s.gpu.load, '%')} · {value(s.cpu, '%')}</dd>
        <dt>Температура GPU</dt><dd>{value(s.gpu.temperature, ' °C')}</dd>
        <dt>Hot Spot GPU</dt><dd>{value(s.temperatures?.hotspot, ' °C')}</dd>
        <dt>Температура VRAM</dt><dd>{value(s.temperatures?.vram, ' °C')}
          {s.temperatures?.vram_source && ' · ' + s.temperatures.vram_source}</dd>
        <dt>Температура CPU</dt><dd>{value(s.temperatures?.cpu, ' °C')}</dd>
        <dt>Драйвер NVIDIA</dt><dd>{s.gpu.driver || '—'}</dd>
        <dt>Версия CUDA по драйверу</dt><dd>{s.gpu.cuda_driver || '—'}</dd>
        <dt>Источник данных</dt><dd>{s.gpu.source === 'nvml' ? 'NVML' : s.gpu.source === 'smi' ? 'nvidia-smi' : 'Недоступен'}</dd>
        <dt>Резерв VRAM для текста · RAM</dt><dd>{gib(s.vram_reserve)} · {gib(s.ram_reserve)}</dd>
        {s.preferences.protection && <><dt>Защита изображений</dt><dd>{s.preferences.protection.mode === 'strict'
          ? '1024 МиБ · сразу' : s.preferences.protection.mode === 'adaptive' ? '1024 МиБ · 2 с'
          : s.preferences.protection.reserve + ' МиБ · ' + s.preferences.protection.seconds + ' с'}</dd></>}
        <dt>Свободно на диске Velvet</dt><dd>{gib(s.disk_free)}</dd>
      </dl>
      <details className="sensor-help muted">
        <summary>Как подключить датчики температуры</summary>
        <p>Для CPU и Hot Spot запустите HWiNFO64 в режиме Sensors-only.
          В настройках включите Shared Memory Support (общая память) и оставьте окно датчиков открытым или свёрнутым.
          В бесплатной версии доступ может отключиться через 12 часов.</p>
        <p>Температура VRAM берётся из NVML или HWiNFO. Прочерк означает, что свежих данных нет.
          Доступность датчиков зависит от оборудования и драйвера.</p>
      </details>
    </section>
    <section className="surface form-section">
      <h2><Database size={18}/> Движки и память</h2>
      <dl className="lab-details">
        <dt>Ollama</dt><dd>{s.owned.ollama ? 'Запущен Velvet' : 'Вне управления'}</dd>
        <dt>ComfyUI</dt><dd>{s.owned.comfyui ? 'Запущен Velvet' : 'Вне управления'}</dd>
        <dt>Модель теста</dt><dd>{s.resident || s.preferences.selection || 'Не выбрана'}</dd>
        <dt>Состояние</dt><dd>{s.state === 'idle' && s.loaded ? 'В памяти' : phases[s.state]}</dd>
      </dl>
      <OllamaMemory ram={s.preferences.ollama_ram} disabled={busy || !!s.queue.length}
        save={ollama_ram => update({ ollama_ram })} />
      <Timer seconds={s.preferences.keep_alive} disabled={busy} save={keep_alive => update({ keep_alive })} />
      <div className="actions">
        <button className="button subtle small" disabled={busy || !!s.queue.length} onClick={recover}>
          <RefreshCw size={14} />{s.state === 'blocked' || !s.resident ? 'Проверить заново' : 'Выгрузить модель'}</button>
      </div>
      <p className="fine muted">Выгрузка освобождает память и сохраняет текущий тестовый диалог.</p>
      <label className="check"><input type="checkbox" checked={s.preferences.monitor} disabled={busy}
        onChange={event => update({ monitor: event.target.checked })} />Монитор в боковом меню</label>
      <h2>Очередь · {s.queue.length}</h2>
      {!s.queue.length && <span className="muted fine">Активных задач нет</span>}
      {s.queue.map((item, index) => <div key={item.id} className="section-title fine">
        <span>{index + 1}. {phases[item.phase]}</span>
        <button className="text-button" onClick={() => cancel(item.id)}>Отменить</button>
      </div>)}
    </section>
  </div>;
}

function Timer({ seconds, disabled, save }: { seconds: number; disabled: boolean; save: (n: number) => void }) {
  const [custom, setCustom] = useState(false);
  const other = custom || !times.some(t => t[0] === seconds);
  return <>
    <label>Хранить модель после ответа
      <select value={other ? 'custom' : seconds} disabled={disabled} onChange={event => {
        const v = event.target.value;
        setCustom(v === 'custom');
        if (v !== 'custom') save(Number(v));
      }}>
        {times.map(([v, text]) => <option value={v} key={v}>{text}</option>)}
        <option value="custom">Своё значение</option>
      </select>
    </label>
    {other && <form className="actions" onSubmit={event => {
      event.preventDefault(); save(Number(new FormData(event.currentTarget).get('duration'))); setCustom(false);
    }}><label>Секунды (1–86400)<input name="duration" type="number" defaultValue={Math.max(1, seconds)}
      required min={1} max={86400} /></label><button className="button subtle small" disabled={disabled}>Сохранить</button></form>}
  </>;
}

function Stats({ metrics: m }: { metrics: Metrics }) {
  const data = [['Первый токен', value(m.ttft_ms, ' мс')], ['Скорость', value(m.tokens_s, ' ток/с')],
    ['Время теста', value(m.total_ms, ' мс')], ['Загрузка', value(m.load_ms, ' мс')],
    ['Токены входа', value(m.prompt_tokens)], ['Токены ответа', value(m.tokens)],
    ['Пик VRAM', gib(m.peak_vram)], ['Пик RAM', gib(m.peak_ram)],
    ['Модель на GPU', gib(m.gpu_mib)], ['В RAM · оценка', gib(m.ram_mib)], ['Размер в памяти', gib(m.model_mib)],
    ['В очереди', value(m.queue_ms, ' мс')], ['Оценка до запуска', gib(m.estimated_mib)]];
  return <section className="surface form-section lab-stats">
    <h2><Gauge size={18} /> Последний тест</h2>
    <div>{data.map(([label, output]) => <div key={label}><small>{label}</small><strong>{output}</strong></div>)}</div>
    <p className="fine muted">Пики по всей системе с шагом около 250 мс. Время до первого видимого токена включает подготовку модели.</p>
  </section>;
}

export function StudioView({ lab, visible, configure, restore, dismiss }: { restore?: Restore; dismiss: () => void; lab: Lab; visible: boolean; configure: () => void }) {
  const s = lab.snapshot;
  return <main hidden={!visible} className={visible ? 'view-scroll lab studio' : undefined}>
    <div className="lab-inner">
      {visible && <header className="view-heading">
        <h1>Студия</h1>
        <p>Создайте сцену с помощником или используйте готовый промт.</p>
      </header>}
      {lab.issue && <p className="lab-alert" role="alert">{lab.issue}</p>}
      {!s && !lab.issue && <p>Проверяем оборудование…</p>}
      {s?.enabled && <>
        {s.gpu.source !== 'nvml' && <p className="lab-alert">Нет данных NVML. Проверьте драйвер NVIDIA.</p>}
        {s.state === 'blocked' && <p className="lab-alert">Освободите память и нажмите «Проверить заново» в обзоре «Тестирования ИИ».</p>}
        <ImageLab visible={visible} studio={{ configure, restore, dismiss, queue: s.queue }} selectedText={s.preferences.selection}
          blocked={s.state === 'blocked' || s.gpu.source !== 'nvml'} refresh={lab.refresh}/>
      </>}
    </div>
  </main>;
}

export function LabView({ lab, settings, visible, imageSettings }: { imageSettings: number; lab: Lab; settings: () => void; visible: boolean }) {
  const [tab, setTab] = useState<'overview' | 'text' | 'images' | 'compare' | 'photos' | 'performance'>('overview');
  useEffect(() => { if (imageSettings) setTab('images'); }, [imageSettings]);
  const [latest, setLatest] = useState<Reading>();
  const [notes,setNotes] = useState<Record<string,string>>({});
  const [notesError,setNotesError] = useState('');
  useEffect(()=>{
    if (lab.snapshot?.enabled && (tab==='text' || tab==='compare')) {
      void request<Record<string,string>>('/lab/ollama/notes').then(data=>{setNotes(data); setNotesError('');})
        .catch(e=>setNotesError(e.message));
    }
  },[lab.snapshot?.enabled,tab]);
  const [models, setModels] = useState<Model[]>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [feedback, setFeedback] = useState('');
  const [options, setOptions] = useState(defaults);
  const [seed, setSeed] = useState('');
  const [autoContinue,setAutoContinue]=useState(false);
  const [think, setThink] = useState('auto');
  const [system, setSystem] = useState('');
  const [draft, setDraft] = useState('');
  const [historyModel, setHistoryModel] = useState('');
  const [history, setHistory] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<Result>();
  const [key, setKey] = useState('');
  const [copied, setCopied] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const refresh = lab.refresh;
  useEffect(() => {
    if (!key) return;
    let stopped = false;
    const url = '/lab/jobs/' + key;
    const source = new EventSource(API + url + '/events');
    function accept(job: Result) {
      if (stopped) return;
      setResult(job);
      if (job.status === 'running' || job.status === 'queued') return;
      source.close();
      stopped = true;
      if (job.status === 'completed') {
        setHistory(old => [...old, { role: 'user', content: question }, { role: 'assistant', content: job.text }]);
        setDraft('');
      } else {
        setIssue(job.error || 'Тест остановлен. Сообщение сохранено в поле ввода.');
      }
      setQuestion('');
      setKey('');
      refresh();
      void request(url, 'DELETE').catch(() => {});
    }
    source.onmessage = event => accept(JSON.parse(event.data));
    source.onerror = () => {
      if (stopped) return;
      void request<Result>(url).then(accept).catch(() => {
        if (stopped) return;
        source.close(); setKey(''); setQuestion('');
        setIssue('Потеряна связь. Проверьте очередь в разделе «Обзор».');
      });
    };
    return () => { stopped = true; source.close(); };
  }, [key, question]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [result?.text, history, tab, question, visible]);

  const s = lab.snapshot;
  const disabled = busy || !!key;
  const model = s?.enabled ? s.preferences.selection : null;
  const known = models?.find(row => row.name === model);
  const name = model || '';
  async function perform(action: () => Promise<void>) {
    setIssue(''); setFeedback(''); setBusy(true);
    try { await action(); }
    catch (e) { setIssue((e as Error).message); }
    finally { setBusy(false); refresh(); }
  }
  function update(patch: Partial<Preferences>) {
    if (!s?.enabled) return;
    void perform(async () => {
      await request('/engines/preferences', 'POST', { ...s.preferences, ...patch });
      setFeedback('Настройки сохранены.');
    });
  }
  function load() {
    void perform(async () => {
      const data = await request<{ catalog: { models: Model[] } }>('/engines/ollama/models', 'POST');
      setModels(data.catalog.models);
    });
  }
  function cancel(id: string) {
    void perform(async () => { await request('/lab/jobs/' + id + '/cancel', 'POST'); });
  }
  function clear() {
    setHistory([]); setIssue(''); setFeedback(''); setResult(undefined); setDraft(''); setCopied(false);
  }
  function send(retry = false, followUp = '') {
    const turns = retry ? history.slice(0, -2) : history;
    const text = retry ? history.at(-2)?.content || '' : followUp || draft;
    if (!model || disabled || unavailable || !text.trim()) return;
    if (options.num_predict >= options.num_ctx) {
      setIssue('Лимит ответа должен быть меньше контекста.'); return;
    }
    if (turns.length >= 100 || turns.reduce((n, t) => n + t.content.length, text.length) > 65536) {
      setIssue('Достигнут лимит тестового диалога. Скопируйте нужные ответы и очистите диалог.'); return;
    }
    void perform(async () => {
      const job = await request<{ id: string }>('/lab/text', 'POST', {
        model, system, auto_continue:autoContinue, messages: [...turns, { role: 'user', content: text }],
        options: { ...options, seed: seed === '' ? null : Number(seed) }, think: think === 'auto' ? null : think === 'on',
      });
      setHistoryModel(model); setHistory(turns); setQuestion(text); setDraft(text); setKey(job.id); setCopied(false);
      setResult({ status: 'queued', phase: 'queued', text: '', metrics: {} });
    });
  }
  const last = history.at(-1)?.content;
  const changed = history.length > 0 && historyModel !== name;
  const unavailable = !s?.enabled || s.state === 'blocked' || s.gpu.source !== 'nvml' || (!!models && !known) || changed;
  return <main hidden={!visible} className={visible ? 'view-scroll lab' : 'lab'}>
    <div className="lab-inner">
      <div className="view-heading">
        <h1>Тестирование ИИ</h1>
        <p>Локальные тесты Ollama и ComfyUI. Диалог и изображения тестов не попадают в память персонажа.</p>
      </div>
      {(issue || lab.issue) && <div role="alert" className="lab-alert">{issue || lab.issue}</div>}
      {feedback && <div role="status" className="lab-feedback">{feedback}</div>}
      {!s && !lab.issue && <p>Проверяем оборудование…</p>}
      {s?.enabled === false && <section className="surface form-section">
        <h2><FlaskConical size={18} /> Тесты доступны в приложении для Windows</h2>
        <p className="muted">Установите Velvet и подключите Ollama в настройках. В веб-демо локальные модели не запускаются.</p>
      </section>}
      {s?.enabled && <>
        <div className="lab-tabs">
          <button aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}>Обзор</button>
          <button aria-pressed={tab === 'text'} onClick={() => setTab('text')}>Текст</button>
          <button aria-pressed={tab === 'images'} onClick={() => setTab('images')}>Изображения</button>
          <button aria-pressed={tab === 'compare'} onClick={() => setTab('compare')}>Сравнение</button>
          <button aria-pressed={tab === 'photos'} onClick={() => setTab('photos')}>Реакции на фото</button>
          <button aria-pressed={tab === 'performance'} onClick={() => setTab('performance')}>Производительность</button>
          <button className="lab-link" onClick={settings}>Настройки движков</button>
        </div>
        {s.gpu.source !== 'nvml' && <p className="lab-alert">Нет данных NVML. Для запуска теста нужен доступ к видеокарте NVIDIA. Проверьте драйвер.</p>}
        {s.state === 'blocked' && <p className="lab-alert">Запуск приостановлен. Освободите память и нажмите «Проверить заново» в обзоре.</p>}
        {tab==='photos' && <section className="surface form-section">
          <h2>Как модели реагируют на фотографию</h2>
          <p>Выберите снимок с компьютера. Получите одну реакцию или сравните до восьми вариантов на одном снимке.</p>
          <p className="muted">Попробуйте прямой ответ двух моделей со зрением. Затем добавьте вариант, в котором одна описывает фото, а другая отвечает.</p>
          <DiscussPhoto source={{preferred:model}} label="Выбрать фото и обсудить" disabled={s.state==='blocked'||s.gpu.source!=='nvml'}/>
        </section>}
        <Comparison visible={tab==='compare'} blocked={s.state==='blocked' || s.gpu.source!=='nvml' || !!s.queue.length}
          refresh={refresh} notes={notes} saved={setNotes} notesError={notesError}/>
        <Performance ram={s.preferences.ollama_ram} visible={visible && tab === 'performance'} blocked={s.state === 'blocked' || s.gpu.source !== 'nvml' || !!s.queue.length}
          refresh={refresh} selected={model} latest={latest}/>
        <ImageLab selectedText={model} onReading={setLatest} visible={visible && tab === 'images'} blocked={s.state === 'blocked' || s.gpu.source !== 'nvml'} refresh={refresh} />
        {tab === 'overview' ? <Overview s={s} busy={disabled} update={update} cancel={cancel} recover={() => void perform(async () => {
          await request('/lab/recover', 'POST'); setFeedback('Проверка завершена. Память доступна.');
        })} /> : tab !== 'text' ? null : <>
          <div className="lab-selector surface">
            <label>Модель Ollama
              <select value={name} disabled={disabled || !models?.length} onChange={event => {
                if (history.length && event.target.value === historyModel) {
                  update({ selection: historyModel }); return;
                }
                if (history.length && !window.confirm('Очистить тестовый диалог для смены модели?')) return;
                clear(); update({ selection: event.target.value });
              }}>
                {!name && <option value="" disabled>Выберите модель</option>}
                {name && !known && <option value={name}>{name}</option>}
                {models?.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
              </select>
            </label>
            <button className="button subtle" disabled={disabled} onClick={load}><RefreshCw size={15}/>Обновить модели</button>
            <span className="fine muted">{known ? [known.quantization, gib(known.bytes == null ? null : known.bytes / 1048576)].filter(Boolean).join(' · ')
              : models?.length === 0 ? 'Установленных моделей нет' : models && name ? 'Модель недоступна' : 'Выбор из настроек'}</span>
          </div>
          {changed && <p className="lab-alert">Модель изменилась. Верните прежнюю модель или очистите диалог перед отправкой.</p>}
          {name && (notesError ? <small role="alert">{notesError}</small>
            : <ModelNote key={name} ollama file={name} text={notes[name]??''} saved={setNotes}/>)}
          <form className="lab-text" onSubmit={event => { event.preventDefault(); send(); }}>
            <section className="surface lab-chat">
              <div className="lab-log" ref={log} role="log" aria-label="Тестовый диалог">
                {!history.length && !question && <div className="lab-intro">
                  <FlaskConical size={30} /><h2>Проверка ответа</h2>
                  <p>{model ? 'Отправьте сообщение, чтобы измерить скорость и расход памяти.' : 'Обновите список и выберите установленную модель.'}</p>
                  <button type="button" className="button subtle small" onClick={() => setDraft('Объясни по-русски в двух предложениях, почему небо голубое.')}>Пример вопроса</button>
                </div>}
                {history.map((turn, i) => <div key={i} className={'lab-turn ' + turn.role}>
                  <b>{turn.role === 'user' ? 'Вы' : 'Ollama'}</b><p>{turn.content}</p>
                </div>)}
                {question && <><div className="lab-turn user"><b>Вы</b><p>{question}</p></div>
                  <div className="lab-turn"><b>{phases[result?.phase || 'queued']}</b><p>{result?.text || '…'}</p></div></>}
              </div>
              {result?.status === 'failed' && result.text && <details className="lab-turn">
                <summary>Незавершённый ответ · в диалог не добавлен</summary><p>{result.text}</p>
              </details>}
              {!!result?.metrics.continuations && <small className="muted" role="status">
                Запросов продолжения · {result.metrics.continuations} из 2</small>}
              {result?.status === 'completed' && result.metrics.limited &&
                <small className="lab-alert" role="status">{result.metrics.stop_reason==='repeat'
                  ? 'Модель повторила прежний текст. Автопродолжение остановлено.'
                  : result.metrics.stop_reason==='capacity' ? 'Достигнут предел размера диалога. Сохраните нужный текст и начните заново.'
                  : 'Достигнут лимит токенов. Продолжите ответ или увеличьте «Лимит ответа» и повторите вопрос.'}</small>}
              {result?.status==='completed' && !result.metrics.limited && result.metrics.stop_reason &&
                <small className="muted">{result.metrics.stop_reason==='stop'?'Ollama завершила ответ.':'Ollama не указала причину остановки.'}</small>}
              {!!history.length && <div className="actions lab-tools">
                <button type="button" className="text-button" disabled={disabled || unavailable || !!draft}
                  onClick={() => send(false, 'Продолжи прерванный ответ с места остановки без повторения предыдущего текста.')}>Продолжить ответ</button>
                <button type="button" className="text-button" disabled={disabled || unavailable} onClick={() => send(true)}><RefreshCw size={14} />Повторить</button>
                <button type="button" className="text-button" disabled={disabled} onClick={() => {
                  void navigator.clipboard.writeText(last || '').then(() => setCopied(true)).catch(() => setIssue('Буфер обмена недоступен.'));
                }}>{copied ? <Check size={14}/> : <Copy size={14}/>}{copied ? 'Скопировано' : 'Копировать'}</button>
                <button type="button" className="text-button" disabled={disabled} onClick={clear}><Trash2 size={14}/>Очистить</button>
              </div>}
              <div className="lab-compose">
                <textarea rows={3} value={draft} aria-label="Тестовое сообщение" placeholder="Напишите сообщение…" maxLength={8192}
                  disabled={disabled} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault(); event.currentTarget.form?.requestSubmit();
                    }
                  }} />
                {key ? <button type="button" className="button danger" disabled={busy} onClick={() => cancel(key)}><Square size={14}/>Остановить</button>
                  : <button className="button primary" disabled={disabled || unavailable || !draft.trim() || !model}>
                    <ArrowUp size={16}/>Отправить</button>}
              </div>
            </section>
            <section className="surface lab-options">
              <h2><SlidersHorizontal size={16}/> Параметры</h2>
              <label>Системная инструкция<textarea rows={2} placeholder="Необязательно" disabled={disabled}
                maxLength={4096} value={system} onChange={event => setSystem(event.target.value)} /></label>
              <div className="form-grid">
                {fields.map(([id, title, min, max, step, hint]) => <label key={id} title={hint}>{title}
                  <input type="number" disabled={disabled} min={min} max={max} step={step} required
                    value={Number.isNaN(options[id]) ? '' : options[id]} onChange={event =>
                      setOptions({ ...options, [id]: event.target.valueAsNumber })} />
                </label>)}
                <label title="Одинаковое зерно помогает повторить результат">Seed
                  <input type="number" disabled={disabled} min="0" max="2147483647" value={seed} placeholder="Случайный"
                    onChange={event => setSeed(event.target.value)} /></label>
                <label>Размышление<select disabled={disabled} value={think} onChange={e => setThink(e.target.value)}>
                  <option value="auto">Авто</option><option value="on">Вкл.</option><option value="off">Выкл.</option>
                </select></label>
              </div>
              <label className="check"><input type="checkbox" checked={autoContinue} disabled={disabled}
                onChange={e=>setAutoContinue(e.target.checked)}/>Продолжать ответ при достижении лимита · до двух запросов</label>
              <button type="button" className="text-button" disabled={disabled} onClick={() => {
                setAutoContinue(false); setOptions(defaults); setSeed(''); setThink('auto'); setSystem('');
              }}>Сбросить параметры</button>
            </section>
          </form>
          <p className="lab-hint"><HardDrive size={14}/> Для теста Ollama запускается из Velvet. Если она открыта отдельно, завершите её через значок в трее.</p>
        </>}
        {tab === 'text' && result && <><Stats metrics={result.metrics} /><RunStats data={result} /></>}
      </>}
    </div>
  </main>;
}

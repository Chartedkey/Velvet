import { useEffect, useState } from 'react';
import { Activity, Cpu, Download, Heart, ImagePlus, Images, Pin, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import { API, categories, dateLabel, portrait, request } from './api';
import type { Category, Character, Diagnostics, ImageParams, Job, Media, Memory, MemoryInput, Settings, State } from './api';
import { Heading } from './character';
import { EngineSettings } from './engines';

export const activeJob = (job: Job) => job.status === 'queued' || job.status === 'running';

export function Studio({ character, value, setValue, jobs, generate, cancel, inChat }: {
  character: Character; value: ImageParams; setValue: (value: ImageParams) => void; jobs: Job[];
  generate: () => void; cancel: (id: string) => void; inChat: boolean;
}) {
  const hints = ['Кофе у окна', 'Вечерний город', 'Портрет в мягком свете'];
  const images = jobs.filter(job => job.kind === 'image');
  return <div className={inChat ? '' : 'view-scroll'}>
    {!inChat && <Heading title="Студия" subtitle="Соберите нейтральную сцену и сохраните демо-иллюстрацию." />}
    <form className={inChat ? '' : 'studio-layout'} onSubmit={event => { event.preventDefault(); generate(); }}>
      <section className={inChat ? 'form-section compact' : 'surface form-section'}>
        <label>Описание сцены<textarea rows={4} maxLength={4000} value={value.prompt} required
          onChange={event => setValue({ ...value, prompt: event.target.value })} placeholder="Например, чашка кофе у дождливого окна…" /></label>
        <div className="chips">{hints.map(hint => <button key={hint} type="button" onClick={() => setValue({ ...value, prompt: hint })}>{hint}</button>)}</div>
        <div className="form-grid">
          {([['clothing', 'Одежда'], ['background', 'Фон'], ['lighting', 'Освещение'], ['style', 'Стиль']] as const).map(([key, label]) =>
            <label key={key}>{label}<input maxLength={150} value={value[key]} onChange={event => setValue({ ...value, [key]: event.target.value })} /></label>)}
          <label>Размер сценария<select value={value.size} onChange={event => setValue({ ...value, size: event.target.value })}>
            <option>512×768</option><option>768×1024</option><option>1024×1024</option>
          </select></label>
        </div>
        <label className="check"><input type="checkbox" checked={value.simulate_oom}
          onChange={event => setValue({ ...value, simulate_oom: event.target.checked })} /> Симулировать нехватку VRAM</label>
        <p className="muted fine">Демо подбирает готовую иллюстрацию по теме. Параметры сохраняются вместе с ней.</p>
        <button className="button primary"><Sparkles size={16} /> Создать демо-иллюстрацию</button>
      </section>
      {!inChat && <aside className="surface studio-preview"><img src={portrait(character)} alt="Визуальный профиль" /><h2>{character.name}</h2><p>{character.appearance || 'Демонстрационный портрет'}</p></aside>}
    </form>
    {!!images.length && <section className="surface form-section queue"><h2>Очередь студии</h2>{images.map((job, index) =>
      <div key={job.id} className="section-title"><span>Иллюстрация {index + 1} · {job.status === 'queued' ? 'В очереди' : 'В работе'}</span>
        <button className="button subtle small" onClick={() => cancel(job.id)}>Отменить</button></div>)}</section>}
  </div>;
}

export function Gallery({ media, linked, mutate, replay }: {
  media: Media[]; linked: Set<string>; mutate: (path: string, method: string) => void; replay: (params: ImageParams) => void;
}) {
  const [favorite, setFavorite] = useState(false);
  const [date, setDate] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const current = media.find(item => item.id === selected);
  const localDate = (iso: string) => new Date(iso).toLocaleDateString('sv-SE');
  const filtered = media.filter(item => (!favorite || item.favorite) && (!date || localDate(item.created_at) === date)).slice().reverse();
  return <div className="view-scroll">
    <Heading title="Галерея" subtitle="Демонстрационные иллюстрации и их параметры." />
    <div className="toolbar">
      <button className="button subtle" aria-pressed={favorite} onClick={() => setFavorite(!favorite)}><Heart size={16} /> Избранное</button>
      <label className="inline-field">Дата<input type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
    </div>
    {!filtered.length && <div className="empty surface"><Images size={31} /><h2>Здесь пока нет иллюстраций</h2><p>Измените фильтры или создайте демо-иллюстрацию из чата.</p></div>}
    <div className="gallery-grid">{filtered.map(item => <article key={item.id} className="surface media-card">
      <button className="media-image" onClick={() => setSelected(item.id)} aria-label={'Открыть: ' + item.parameters.prompt}><img src={item.url} alt={item.parameters.prompt} /></button>
      <div className="media-caption"><div><strong>{item.parameters.prompt}</strong><p className="muted fine">{dateLabel(item.created_at)}</p></div>
        <button className="icon-btn" title="Избранное" aria-label="Избранное иллюстрации" aria-pressed={item.favorite}
          onClick={() => mutate('/media/' + item.id + '?favorite=' + !item.favorite, 'PATCH')}><Heart size={19} fill={item.favorite ? 'currentColor' : 'none'} /></button></div>
    </article>)}</div>
    {current && <Modal title={current.parameters.prompt} close={() => setSelected(null)}>
      <img className="modal-media" src={current.url} alt={current.parameters.prompt} />
      <p className="muted">{[current.parameters.clothing, current.parameters.background, current.parameters.lighting, current.parameters.style, current.parameters.size].filter(Boolean).join(' · ')}</p>
      <div className="actions">
        <a className="button subtle" href={current.url} download><Download size={16} /> Экспорт</a>
        <button className="button subtle" onClick={() => replay(current.parameters)}><RefreshCw size={16} /> Повторить в студии</button>
        <button className="button danger" onClick={() => {
          const message = linked.has(current.id) ? 'Удалить иллюстрацию? В связанном сообщении останется отметка об удалении.' : 'Удалить иллюстрацию?';
          if (window.confirm(message)) mutate('/media/' + current.id, 'DELETE');
        }}><Trash2 size={16} /> Удалить</button>
      </div>
    </Modal>}
  </div>;
}

export function Modal({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  return <dialog className="modal" ref={element => { if (element && !element.open) element.showModal(); }}
    onCancel={event => { event.preventDefault(); close(); }} aria-label={title}>
    <header className="section-title"><h2>{title}</h2><button className="icon-btn" aria-label="Закрыть" onClick={close}><X size={20} /></button></header>
    {children}
  </dialog>;
}

const emptyMemory: MemoryInput = { content: '', category: 'Факты', pinned: false, source: null };

export function MemoryView({ state, mutate }: {
  state: State; mutate: (path: string, method: string, body?: unknown) => Promise<boolean>;
}) {
  const [category, setCategory] = useState<Category | 'Все'>('Все');
  const [editor, setEditor] = useState<MemoryInput & { id?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Memory[]>();
  const [issue, setIssue] = useState('');
  const [sources, setSources] = useState<{role:string;content:string;created_at:string}[]>();
  const pending = state.memories.filter(item => item.status === 'draft').length;
  useEffect(() => {
    if (!query.trim()) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      request<Memory[]>('/memories?query=' + encodeURIComponent(query), 'GET', undefined, controller.signal)
        .then(rows => { if (!controller.signal.aborted) setMatches(rows); })
        .catch(() => { if (!controller.signal.aborted) setIssue('Не удалось найти записи.'); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, state.memories]);
  const filtered = (query.trim() ? matches || [] : state.memories).filter(item => category === 'Все' || item.category === category)
    .sort((a, b) => Number(b.status === 'draft') - Number(a.status === 'draft') || Number(b.pinned) - Number(a.pinned));
  function change(item: Memory, patch: Partial<MemoryInput>) {
    const { content, category, pinned, source, keywords } = item;
    void mutate('/memories/' + item.id, 'PUT', { content, category, pinned, source, keywords, ...patch });
  }
  return <div className="view-scroll">
    <Heading title="Память" subtitle="В ответы попадают только подтверждённые записи. Закреплённые получают приоритет." />
    <div className="toolbar">
      <button className="button primary" onClick={() => setEditor({ ...emptyMemory })}>Добавить запись</button>
      <button className="button subtle" disabled={!state.memories.length} onClick={() => {
        if (window.confirm('Очистить память и черновики? Переписка и резервные копии сохранятся.')) void mutate('/memories', 'DELETE');
      }}><Trash2 size={16} /> Очистить память</button>
    </div>
    <label className="memory-search">Поиск по тексту и темам
      <input type="search" value={query} maxLength={300} placeholder="Например, новоселье" onChange={event => {
        setIssue(''); setQuery(event.target.value); setMatches(undefined);
      }}/>
    </label>
    {issue && <p role="alert">{issue}</p>}
    {pending > 0 && <p className="draft-hint">На проверке · {pending}. Сверьте черновики с перепиской. {pending >= 10 && 'Разберите их, чтобы получать новые предложения.'}</p>}
    <div className="chips">{(['Все', ...categories] as const).map(label => <button key={label} aria-pressed={category === label}
      onClick={() => setCategory(label)}>{label}</button>)}</div>
    {!filtered.length && <div className="empty surface"><Pin size={28} /><h2>{query.trim() ? matches ? 'Совпадений нет' : 'Поиск…' : 'Нет записей в этой категории'}</h2></div>}
    <div className="stack">{filtered.map(item => {
      const proposed = item.status === 'draft';
      const { id, content, category, pinned, source, keywords } = item;
      return <article key={id} className={'surface memory-card' + (proposed ? ' proposed' : '')}>
        <div><p className="muted fine">{category} · {dateLabel(item.created_at)} · {proposed ? 'Черновик' : 'Подтверждено'}</p><p>{content}</p>
          {keywords && <p className="keywords">Темы · {keywords}</p>}
          {source ? <button className="button subtle small" onClick={() => {
            void request<NonNullable<typeof sources>>('/memories/' + id + '/sources').then(setSources)
              .catch(() => setIssue('Не удалось открыть источник.'));
          }}>Показать источник</button> : <small className="muted">Добавлено вручную или из демо</small>}</div>
        <div className="actions">
          {!proposed && <button className="icon-btn" aria-label={pinned ? 'Открепить' : 'Закрепить'} aria-pressed={pinned}
            onClick={() => change(item, { pinned: !pinned })}><Pin size={18} fill={pinned ? 'currentColor' : 'none'} /></button>}
          <button className="button subtle small" onClick={() => setEditor({ id, content, category, pinned, source, keywords })}>
            {proposed ? 'Проверить' : 'Изменить'}</button>
          <button className="icon-btn" aria-label={proposed ? 'Отклонить черновик' : 'Удалить запись'} onClick={() => {
            if (window.confirm(proposed ? 'Отклонить черновик?' : 'Удалить запись из памяти? Переписка и резервные копии сохранятся.')) void mutate('/memories/' + id, 'DELETE');
          }}><Trash2 size={18} /></button>
        </div>
      </article>;
    })}</div>
    {sources && <Modal title="Источник записи" close={() => setSources(undefined)}>
      <div className="stack">{!sources.length && 'Сообщение недоступно.'}{sources.map((row, i) => <div key={i}>
        <strong>{row.role === 'user' ? 'Вы' : state.character?.name} · {dateLabel(row.created_at)}</strong>
        <p className="source-text">{row.content}</p>
      </div>)}</div>
    </Modal>}
    {editor && <Modal title={editor.id ? 'Проверка записи' : 'Новая запись'} close={() => setEditor(null)}>
      <form className="form-section compact" onSubmit={event => {
        event.preventDefault();
        const { id, ...body } = editor;
        setSaving(true);
        void mutate(id ? '/memories/' + id : '/memories', id ? 'PUT' : 'POST', body)
          .then(ok => { if (ok) setEditor(null); }).finally(() => setSaving(false));
      }}>
        <label>Текст записи<textarea maxLength={4000} required value={editor.content} onChange={event => setEditor({ ...editor, content: event.target.value })} /></label>
        <label>Темы и синонимы<input maxLength={160} value={editor.keywords || ''} placeholder="Через запятую"
          onChange={event => setEditor({ ...editor, keywords: event.target.value })}/></label>
        <label>Категория<select value={editor.category} onChange={event => setEditor({ ...editor, category: event.target.value as Category })}>
          {categories.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Источник<select value={editor.source ?? ''} onChange={event => setEditor({ ...editor, source: event.target.value || null })}>
          <option value="">Вручную</option>
          {state.messages.map(item => <option key={item.id} value={item.id}>{item.content.slice(0, 60)}</option>)}
          {editor.source && !state.messages.some(item => item.id === editor.source) && <option value={editor.source}>Сохранённый источник</option>}
        </select></label>
        <p className="muted fine">Проверьте факты. После сохранения запись станет доступна персонажу. Другие записи сохранятся.</p>
        <button className="button primary" disabled={saving}>Сохранить запись</button>
      </form>
    </Modal>}
  </div>;
}

interface StorageStatus {
  root: string;
  folders: Partial<Record<string, string>>;
  free_bytes: number;
  can_open: boolean;
}

const storageLabels = {
  core: 'Каталог приложения', engines: 'Движки', models: 'Модели', data: 'Пользовательские данные',
  workflows: 'Workflow', backups: 'Резервные копии', cache: 'Кэш', logs: 'Журналы',
} as const;

function StorageSettings({ storage, setStorage }: {
  storage: StorageStatus | null; setStorage: (value: StorageStatus) => void;
}) {
  const [error, setError] = useState('');
  function refresh() {
    setError('');
    void request<StorageStatus>('/storage').then(setStorage).catch(issue => setError(issue.message));
  }
  useEffect(refresh, [setStorage]);

  function open(path: string) {
    setError('');
    void request(path, 'POST').catch(issue => setError(issue.message));
  }

  return <section className="surface form-section">
    <div className="section-title"><h2>Хранилище</h2><button className="button subtle small" onClick={refresh}>Обновить сведения</button></div>
    {error && <p className="error" role="alert">{error}</p>}
    {storage && <dl className="diagnostics storage-paths">
      <dt>Корневая папка Velvet</dt><dd>{storage.root}</dd>
      {Object.entries(storageLabels).map(([key, label]) => {
        const path = storage.folders[key];
        return path ? <div className="storage-row" key={key}>
          <dt>{label}</dt><dd><span>{path}</span>
            {storage.can_open && <button className="button subtle small" aria-label={'Открыть в проводнике: ' + label}
              onClick={() => open('/storage/open/' + key)}>Открыть</button>}
          </dd>
        </div> : null;
      })}
      <dt>Свободное место на диске</dt><dd>{(storage.free_bytes / 1024 ** 3).toFixed(1)} ГиБ</dd>
    </dl>}
    {storage?.can_open && <div className="actions">
      <button className="button subtle" onClick={() => open('/storage/open/root')}>Открыть корневую папку</button>
      <button className="button primary" onClick={() => open('/desktop/updates')}>Обновления Velvet</button>
    </div>}
  </section>;
}

function LogActions() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function run(action: 'collect' | 'open' | 'clear') {
    if (action === 'clear' && !window.confirm('Очистить рабочие журналы Velvet? ZIP-архивы сохранятся.')) return;
    setBusy(true);
    setError('');
    setMessage(action === 'collect' ? 'Собираем журналы…' : '');
    try {
      const result = await request<{ message: string }>(
        '/desktop/logs/' + action + (action === 'clear' ? '?confirmed=true' : ''), 'POST');
      setMessage(result.message);
    } catch (issue) {
      setMessage('');
      setError((issue as Error).message);
    } finally { setBusy(false); }
  }
  return <>
    <p className="muted fine">В ZIP войдут технические события за последние 7 дней, версии движков и сведения об устройстве.
      Архив останется на компьютере. После сборки откроется Проводник.</p>
    <div className="actions">
      <button disabled={busy} className="button primary small" onClick={() => void run('collect')}>Собрать журналы</button>
      <button disabled={busy} className="button subtle small" onClick={() => void run('open')}>Открыть папку журналов</button>
      <button disabled={busy} className="button subtle small" onClick={() => void run('clear')}>Очистить журналы</button>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}

export function SettingsView({ state, save, reset }: { state: State; save: (settings: Settings) => void; reset: () => void }) {
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const profile = state.profiles[state.settings.profile];
  const gib = (bytes: number) => (bytes / (1024 ** 3)).toFixed(1) + ' ГиБ';
  function scan() {
    setBusy(true);
    setError('');
    void request<Diagnostics>('/diagnostics').then(setDiagnostics)
      .catch(issue => setError(issue.message)).finally(() => setBusy(false));
  }
  return <div className="view-scroll">
    <Heading title="Настройки" subtitle="Локальные данные, движки и аппаратный профиль." />
    <StorageSettings storage={storage} setStorage={setStorage} />
    <EngineSettings />
    <section className="surface form-section">
      <h2><Cpu size={18} /> Производительность</h2>
      <div className="form-grid">
        <label>Профиль производительности<select value={state.settings.profile} onChange={event => save({
          ...state.settings, profile: event.target.value as Settings['profile'],
        })}>{Object.entries(state.profiles).map(([key, value]) => <option value={key} key={key}>{value.label}</option>)}</select></label>
        <label>Аппаратный профиль<select value={state.settings.hardware} onChange={event => save({
          ...state.settings, hardware: event.target.value as Settings['hardware'],
        })}><option value="auto">Авто · диагностика устройства</option><option value="target">Вручную · целевой ПК Windows</option></select></label>
      </div>
      {state.settings.hardware === 'target' && <p>Intel Core i5-13500 · RTX 4070 Ti · ожидаемые 12 ГБ VRAM · 64 ГБ RAM</p>}
      {!state.image_workspace && <p className="muted">Условный бюджет демо-изображения {profile.image_mib} МиБ · темп потока {profile.chunks} · 1 активная задача. GPU не требуется.</p>}
    </section>
    <section className="surface form-section">
      <div className="section-title"><h2><Activity size={18} /> Диагностика</h2><button className="button subtle small" disabled={busy} onClick={scan}><RefreshCw size={15} /> {busy ? 'Проверяем…' : 'Проверить устройство'}</button></div>
      {error && <p className="error">{error}</p>}
      {storage?.can_open && <LogActions />}
      {diagnostics && <dl className="diagnostics">
        <dt>Версия</dt><dd>{diagnostics.version}</dd>
        <dt>GPU</dt><dd>{diagnostics.gpu.available ? diagnostics.gpu.name : diagnostics.gpu.reason}</dd>
        <dt>VRAM / драйвер</dt><dd>{diagnostics.gpu.available ? `${diagnostics.gpu.free} / ${diagnostics.gpu.total} МиБ · ${diagnostics.gpu.driver}` : 'Недоступно'}</dd>
        <dt>CUDA</dt><dd>{diagnostics.cuda}</dd>
        <dt>RAM свободно / всего</dt><dd>{gib(diagnostics.ram_free)} / {gib(diagnostics.ram_total)}</dd>
        <dt>Свободно на диске</dt><dd>{gib(diagnostics.disk_free)}</dd>
        <dt>Каталог данных</dt><dd>{diagnostics.data_path}</dd>
      </dl>}
    </section>
    <section className="surface form-section">
      <h2>Движки и данные</h2>
      <dl className="diagnostics">
        {state.image_workspace?<><dt>Генерация изображений</dt><dd>ComfyUI · локально</dd></>:<><dt>Чат и изображения</dt><dd>{state.chat ? 'Чат · локальная Ollama' : 'Чат · демонстрационный режим'}</dd></>}
        <dt>Язык</dt><dd>Русский</dd>
        <dt>Облачные запросы</dt><dd>Выключены · $0 из $15/месяц</dd>
        <dt>Импорт из резервной копии</dt><dd>При запуске Windows-версии, если база отсутствует</dd>
      </dl>
      <p className="muted fine">Резервная копия SQLite содержит фото, историю и настройки. Храните её локально. PNG и параметры Галереи нужно копировать отдельно.</p>
      <div className="actions"><a className="button subtle" href={API + '/backup'} download><Download size={16} /> Скачать резервную копию</a>
      {!state.image_workspace && <button className="button danger" onClick={() => {
        if (window.confirm('Очистить все локальные данные, включая фото, диалог и настройки?')) reset();
      }}><Trash2 size={16} /> Очистить локальные данные</button>}</div>
    </section>
  </div>;
}

export function EmptyCharacter({ onStart }: { onStart: () => void }) {
  return <div className="empty surface"><ImagePlus size={32} /><h2>Сначала создайте персонажа</h2>
    <button className="button primary" onClick={onStart}>К первому запуску</button></div>;
}

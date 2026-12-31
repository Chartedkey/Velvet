import { useEffect, useState } from 'react';
import { Download, Gauge, Play, Square } from 'lucide-react';
import { request } from './api';
import { ModelMemory, ModelSelect, useRun } from './labTools';
import type { Run } from './labTools';
import type { Config } from './imageLab';

type Point = [number, number | null, number, number | null, number | null, string];
export type Reading = {
  status: string; phase?: string; kind?: string; reason?: string; release_blocked?: boolean; metrics: Partial<Record<'before_free'|'next_target_mib'|'profile_mib'|'observed_mib'|'gpu_mib'|'ram_mib'|'target_mib'|'shortage_mib'|'memory_rechecks'|'detect_ms'|'scene_ms'|'detail_ms'|'peak_scene_vram'|'peak_detail_vram'|'min_free'|'low_ms'|'vram_total'|'ram_total'|'graph_ms'|'release_ms'|'engine_ms'|'switch_ms'|'after_free'|'ttft_ms'|'tokens_s'|'load_ms'|'total_ms'|'peak_vram'|'peak_face'|'peak_encode'|'peak_sample'|'peak_decode'|'queue_ms',number>> & {warm?: boolean; critical_first?: boolean};
  trace?: Point[]; stages?: [number, string][]; node?: string; steps?: number[]; interval_ms?: number;
  warning?: {free: number; elapsed_ms: number}; memory_mode?: string;
  protection?: {reserve: number; seconds: number; mode: string};
};
export type Report = { version: string; profile: string; parameters: Record<string, string | number>; runs: Reading[] };
type Series = Run & { report?: Report; index?: number; current?: Reading };
const names: Record<string, string> = {
  SetLatentNoiseMask: 'Маска лица', detecting: 'Поиск лица', preparing_patch: 'Подготовка лица', compositing: 'Сборка кадра',
  CLIPVisionLoader: 'Загрузка CLIP Vision', IPAdapterModelLoader: 'Загрузка IP-Adapter',
  IPAdapterAdvanced: 'Обработка лица', matrix_alignment: 'Несовместимый размер матрицы', LoadImage: 'Загрузка референса', VAEEncode: 'Кодирование референса',
  VAEDecodeTiled: 'Декодирование VAE по частям', ModelComputeDtype: 'Выбор точности',
  CheckpointLoaderSimple: 'Загрузчик checkpoint', UNETLoader: 'Загрузчик модели', CLIPLoader: 'Загрузчик энкодера',
  CLIPSetLastLayer: 'Слой CLIP', VAELoader: 'Загрузчик VAE', CLIPTextEncode: 'Обработка текста',
  KSampler: 'Сэмплирование', VAEDecode: 'Декодирование VAE', PreviewImage: 'Вывод изображения',
  EmptyLatentImage: 'Подготовка холста', EmptyFlux2LatentImage: 'Подготовка холста', ConditioningZeroOut: 'Обработка условий',
  waiting_vram: 'Ожидание свободной VRAM', comfy_stop: 'Остановка ComfyUI', starting: 'Запуск', checking: 'Проверка', loading: 'Загрузка', generating: 'Ответ', rendering: 'Выполнение графа',
  releasing: 'Выгрузка', saving: 'Получение PNG', comfy_start: 'Запуск ComfyUI', queued: 'Ожидание',
  completed: 'Готово', failed: 'Ошибка', cancelled: 'Остановлено', running: 'Выполняется',
  preflight: 'Оценка до запуска', engine_oom: 'Ошибка памяти движка', vram_duration: 'Длительное снижение VRAM',
  vram_strict: 'Резерв VRAM', critical_vram: 'Критический минимум VRAM', ram_limit: 'Резерв RAM',
  placement: 'Размещение модели', telemetry: 'Отсутствуют данные NVML',
  gpu: 'Только GPU', balanced: 'Сбалансированный', conserve: 'Экономия VRAM',
};
const sec = (n?: number) => n == null ? '—' : (n / 1000).toLocaleString('ru-RU', {maximumFractionDigits: 2}) + ' с';
const size = (n?: number) => n == null ? '—' : (n / 1024).toFixed(1) + ' ГиБ';

function Chart({ data, col, label, max, threshold }: {
  data: Reading; col: 1|2|3|4; label: string; max: number; threshold?: number;
}) {
  const points = data.trace || [];
  const values = points.map(p => p[col]).filter((v): v is number => v !== null);
  if (!values.length) return <small>{label} · нет данных</small>;
  const end = points[points.length - 1][0] || 1;
  const x = (n: number) => Math.round(n / end * 480);
  const y = (n: number) => 78 - Math.round(n / Math.max(1, max) * 74);
  const path = points.map((p, i) => {
    const prev = points[i-1];
    const skip = !prev || prev[col] == null || p[0] - prev[0] > (data.interval_ms || 250) * 3;
    return p[col] == null ? '' : (skip ? 'M' : 'L') + x(p[0]) + ',' + y(p[col]);
  }).join(' ');
  return <div className={'lab-plot plot-' + col}>
    <small>{label} · пик {col <= 2 ? size(Math.max(...values)) : Math.max(...values) + (col === 3 ? '%' : ' °C')}</small>
    <svg role="img" aria-label={label} viewBox="0 0 480 82" preserveAspectRatio="none">
      {[4,41,78].map(v => <path key={v} stroke="#403448" d={'M0,' + v + 'h480'}/>)}
      {data.stages?.map(([ms],i) => <path key={i} d={'M'+x(ms)+',0v82'} stroke="#806c8b" strokeOpacity=".5"/>)}
      {threshold != null && <path stroke="#f8a47a" strokeDasharray="5 4" d={'M0,'+y(threshold)+'h480'}/>}
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      {points.length === 1 && <circle cx={x(end)-3} cy={y(values[0])} r={3} fill="currentColor"/>}
    </svg>
    <small className="lab-axis"><span>0 с</span>{threshold != null && <span>Пунктир · граница резерва</span>}<span>{sec(end)}</span></small>
  </div>;
}

export function RunStats({ data: d, expanded = false }: { data: Reading; expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  const m = d.metrics;
  const detecting = d.phase === 'detecting';
  const live = d.status === 'running';
  const limit = d.protection?.reserve;
  const trace = d.trace || [];
  const last = trace[trace.length - 1];
  return <div className="lab-readings">
    {d.warning && d.protection && <div className="lab-alert" role="status">Свободно {d.warning.free} МиБ VRAM.
      До остановки {sec(Math.max(0, d.protection.seconds * 1000 - d.warning.elapsed_ms))}</div>}
    {d.release_blocked && <strong>Выгрузка не подтверждена</strong>}
    {d.reason && <strong>{names[d.reason] || d.reason}</strong>}
    {d.protection && <small>{names[d.memory_mode || 'gpu']} · резерв {limit} МиБ · {d.protection.seconds
      ? 'задержка ' + d.protection.seconds + ' с' : 'строгая защита'}</small>}
    {d.protection && <b>{live && d.phase !== 'rendering' ? names[d.phase || ''] :
      (live ? 'Узел · ' : 'Последний узел · ') + (names[d.node || ''] || 'этап не определён')}
      {d.steps && ' · ' + d.steps.join(' / ')}</b>}
    {detecting && <small>Поиск на CPU · до 15 с. Можно остановить поиск и выбрать лицо вручную на сохранённой сцене.</small>}
    {live && !detecting && last && <small>{sec(last[0])} · VRAM {size(last[1] ?? undefined)} · RAM {size(last[2])} · GPU {last[4] ?? '—'} °C</small>}
    {m.min_free != null && <small>Минимум свободной VRAM {m.min_free} МиБ
      {m.low_ms != null && (m.low_ms === 0 ? ' · одиночный замер ниже резерва' : ' · дольше всего ниже резерва ' + sec(m.low_ms))}</small>}
    {m.critical_first && <small>Критический минимум при первом замере ниже резерва. Остановка без задержки.</small>}
    {(m.peak_encode != null || m.peak_sample != null || m.peak_decode != null) &&
      <small>Пики VRAM по системе · текст {size(m.peak_encode)} · сэмплирование {size(m.peak_sample)} · VAE {size(m.peak_decode)}</small>}
    {m.peak_face != null && <small>Пик VRAM по системе при обработке лица · {size(m.peak_face)}</small>}
    {m.scene_ms != null && <small>Граф сцены · {sec(m.scene_ms)} · пик VRAM {size(m.peak_scene_vram)}</small>}
    {m.detect_ms != null && <small>Поиск лица на CPU · {sec(m.detect_ms)}</small>}
    {m.detail_ms != null && <small>Граф лица · {sec(m.detail_ms)} · пик VRAM {size(m.peak_detail_vram)}</small>}
    {m.graph_ms != null && <small>Запуск движка {sec(m.engine_ms)} · граф {sec(m.graph_ms)} · выгрузка {sec(m.release_ms)}</small>}
    {m.queue_ms != null && <small>Ожидание в очереди {sec(m.queue_ms)}</small>}
    {m.switch_ms != null && <small>Подготовка к смене движка {sec(m.switch_ms)}</small>}
    {(m.before_free != null || m.after_free != null) && <small>Свободная VRAM по системе · до загрузки {m.before_free ?? '—'} МиБ · после задачи {m.after_free ?? '—'} МиБ</small>}
    {m.target_mib != null && <small>Целевой запас ComfyUI · {m.target_mib} МиБ</small>}
    {m.next_target_mib != null && <small>При следующем запуске ComfyUI увеличит целевой запас до {m.next_target_mib} МиБ или выше.</small>}
    {m.observed_mib != null && <small>Ранее измеренный расход · {m.observed_mib} МиБ</small>}
    {m.profile_mib != null && <small>Оценка сохранена · с резервом потребуется {m.profile_mib + 1024} МиБ</small>}
    {!!m.memory_rechecks && <small>Повторных проверок VRAM · {m.memory_rechecks}</small>}
    {d.reason === 'preflight' && m.shortage_mib != null && <small>Для запуска не хватило {m.shortage_mib} МиБ</small>}
    {d.kind === 'text' && <small>Первый токен {sec(m.ttft_ms)} · {m.tokens_s ?? '—'} ток/с · загрузка {sec(m.load_ms)}
      {m.warm != null && (m.warm ? ' · уже в памяти' : ' · без загруженной модели')}</small>}
    {!!trace.length && <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>Графики и этапы</summary>
      {open && <><div className="lab-plots">
        <Chart data={d} col={1} label="Видеопамять" max={m.vram_total || 1}
          threshold={limit && m.vram_total ? m.vram_total - limit : undefined}/>
        <Chart data={d} col={2} label="Оперативная память" max={m.ram_total || 1}/>
        <Chart data={d} col={3} label="Загрузка GPU" max={100}/>
        <Chart data={d} col={4} label="Температура GPU" max={110}/>
      </div>
      <small>Показатели всей системы. Замеры примерно каждые 250 мс. Разрывы означают пропуски.</small>
      {!!d.stages?.length && <ol className="lab-timeline">{d.stages.map(([ms, name],i) =>
        <li key={i}><time>{sec(ms)}</time>{names[name] || name}</li>)}</ol>}
      </>}
    </details>}
  </div>;
}

function saveReport(report: Report) {
  const href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = href; link.download = 'Velvet-performance-' + Date.now() + '.json';
  link.click(); window.setTimeout(() => URL.revokeObjectURL(href), 5000);
}

export function ReportExport({ report }: { report: Report }) {
  return <div className="lab-export">
    <button type="button" className="button subtle" onClick={() => saveReport(report)}><Download size={15}/>Сохранить отчёт</button>
    <details><summary>Посмотреть обезличенный JSON</summary><pre>{JSON.stringify(report,null,2)}</pre></details>
  </div>;
}

const sequence = ['Текст · первый ответ', 'Текст · повтор', 'Изображение · первый запуск', 'Изображение · повтор', 'Возврат к тексту'];

function advice(r: Reading) {
  const m = r.metrics;
  if (r.status === 'cancelled') return 'Проверка остановлена.';
  if (m.next_target_mib) return 'Повторите тест с увеличенным запасом ComfyUI. Размер кадра останется прежним.';
  if (m.profile_mib && m.before_free != null && m.profile_mib + 1024 > m.before_free)
    return 'Пробный запуск прошёл, но для повторного запуска с запасом потребуется ещё ' + (m.profile_mib + 1024 - m.before_free) + ' МиБ.';
  if (r.reason === 'telemetry') return 'Проверьте драйвер NVIDIA и доступность NVML.';
  if (r.reason === 'ram_limit') return 'Освободите оперативную память перед новой проверкой.';
  if (r.release_blocked) return 'Проверьте выгрузку в разделе «Обзор».';
  if (r.status !== 'completed' && !['preflight','critical_vram','vram_duration','vram_strict','engine_oom','placement'].includes(r.reason || ''))
    return 'Проверьте доступность модели и движка.';
  if (r.status !== 'completed' || (m.min_free ?? 0) < (r.protection?.reserve ?? 1024) + 256) {
    const action = r.kind === 'image' && r.memory_mode !== 'conserve'
      ? 'Попробуйте «Экономия VRAM» с разрешением на RAM и повторите тест.'
      : 'Закройте приложения, занимающие видеопамять, и повторите тест.';
    return (r.status === 'completed' ? 'Малый запас. ' : 'Запуск не прошёл проверку памяти. ') + action;
  }
  return 'Сохраните текущие настройки. Для тестовой задачи памяти хватило.';
}

export function Performance({ visible, blocked, refresh, selected, latest, ram }: {
  ram?: boolean;
  visible: boolean; blocked: boolean; refresh: () => void; selected?: string|null; latest?: Reading;
}) {
  const [config, setConfig] = useState<Config>();
  const [id, setId] = useState('');
  const [model, setModel] = useState('');
  const [issue, setIssue] = useState('');
  const [index, setIndex] = useState(-1);
  const [catalog, setCatalog] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const series = useRun<Series>(refresh);
  const { busy, result } = series;
  const report = result?.report;
  const binding = config?.models[id];
  const allowRam = !!binding?.memory_mode && binding.memory_mode !== 'gpu';
  useEffect(() => {
    if (!visible || busy) return;
    let closed = false;
    void request<Config>('/lab/images').then(data => {
      if (closed) return;
      setConfig(data); setIssue('');
      setId(previous => data.models[previous] ? previous : Object.keys(data.models)[0] || '');
    }).catch(e => { if (!closed) setIssue(e.message); });
    return () => { closed = true; };
  }, [visible, busy]);
  if (!visible) return null;
  const images = Object.entries(config?.models || {});
  const choices = [
    ...catalog.map(name => ({key:'text/'+name, label:name})),
    ...images.map(([key,m]) => ({key:'image/'+key, label:(m.display_name || m.components.checkpoint || m.components.diffusion_model)
      + ' · ' + (m.defaults.width || config?.profiles[m.profile]?.defaults.width) + ' × ' + (m.defaults.height || config?.profiles[m.profile]?.defaults.height)
      + ' · ' + names[m.memory_mode || 'gpu']})),
  ];
  const checked = choices.filter(c => chosen.includes(c.key));
  function calibrate() {
    const bindings = images.filter(([k]) => chosen.includes('image/'+k)).map(([,b]) => b);
    setLabels(checked.map(c => c.label)); setIndex(-1);
    void series.start('/lab/benchmark', {calibrate:true, models:catalog.filter(n => chosen.includes('text/'+n)),
      bindings, allow_ram:bindings.some(b => (b.memory_mode || 'gpu') !== 'gpu')});
  }
  const memory = report?.profile === 'memory';
  const focus = index >= 0 ? report?.runs[index] : result?.current || report?.runs.at(-1);
  return <div className="lab-performance">
    <section className="surface form-section">
      <h2><Gauge size={18}/> Тест производительности</h2>
      <p className="muted fine">Два ответа Ollama, два изображения с Seed 42 и возврат к тексту. Используются нейтральные задания. PNG останутся в Tests/Images.</p>
      <div className="form-grid">
        <ModelSelect catalog={setCatalog} value={model} set={setModel} disabled={busy} selected={selected}/>
        <label>Сохранённая модель изображений<select disabled={busy || !config} value={id} onChange={e => setId(e.target.value)}>
          {Object.entries(config?.models || {}).map(([key,m]) => <option key={key} value={key}>
            {m.display_name || m.components.checkpoint || m.components.diffusion_model}</option>)}
        </select></label>
      </div>
      {binding ? <small>{config?.profiles[binding.profile]?.label} · {names[binding.memory_mode || 'gpu']} · {binding.defaults.width || config?.profiles[binding.profile]?.defaults.width} × {binding.defaults.height || config?.profiles[binding.profile]?.defaults.height}</small>
        : <small>Сначала сохраните конфигурацию на вкладке «Изображения».</small>}
      {(issue || series.error) && <div className="lab-alert" role="alert">{issue || series.error}</div>}
      <div className="actions">
        {series.active && !labels.length ? <button className="button subtle" onClick={() => void series.cancel()}><Square size={16}/>Остановить серию</button> :
          <button className="button primary" disabled={!binding || !model || blocked || busy || !!issue} onClick={() => {
            setIndex(-1); setLabels([]); void series.start('/lab/benchmark', { model, binding, allow_ram: allowRam });
          }}><Play size={16}/>Запустить тестирование</button>}
        {!labels.length && result && <strong>{busy ? 'Этап ' + (result.index || 1) + ' из 5' : names[result.status]}</strong>}
      </div>
      {report && !memory && !busy && <ReportExport report={report}/>}
    </section>
    <section className="surface form-section memory-check">
      <h2>Автоматический тест памяти</h2>
      <p className="muted fine">Выберите до шести моделей. Velvet проверит их по очереди на нейтральных заданиях и выгрузит после каждого запуска. Для картинок используются сохранённые размеры и режим памяти. При малом запасе в режиме «Экономия VRAM» Velvet запомнит более осторожную настройку. PNG останутся в Tests/Images.</p>
      <strong>Ollama · {ram ? 'GPU и RAM' : 'Только GPU'} · контекст 4096</strong>
      {!catalog.length && <small>Нажмите «Обновить список» выше для выбора текстовых моделей.</small>}
      {choices.map(({key,label},i) => <div key={key}>
        {i === catalog.length && <strong>ComfyUI · сохранённые модели</strong>}
        <label className="check"><input type="checkbox" checked={chosen.includes(key)}
          disabled={busy || (checked.length >= 6 && !chosen.includes(key))}
          onChange={e => setChosen(e.target.checked ? [...chosen,key] : chosen.filter(k => k!==key))}/>{label}</label>
      </div>)}
      <small>В режиме «Только GPU» тест Ollama уточняет оценку по замеру и сохраняет её на компьютере. При пробном запуске допуск к оценке до 128 МиБ. Защита и резерв остаются включёнными.</small>
      <div className="actions">{series.active && labels.length > 0
        ? <button className="button subtle" onClick={() => void series.cancel()}>Остановить проверку</button>
        : <button className="button primary" disabled={!checked.length || blocked || busy || (!!issue && checked.some(c=>c.key.startsWith('image/')))}
            onClick={calibrate}><Play size={16}/>Проверить память · {checked.length}</button>}
      </div>
      {labels.length > 0 && result && <strong role="status">{busy ? 'Проверка ' + (result.index || 1) + ' из ' + labels.length
        : result.status === 'completed' && report ? 'Прошли проверку · ' + report.runs.filter(r => r.status === 'completed').length + ' из ' + labels.length
        : names[result.status]}</strong>}
      {memory && !busy && <ReportExport report={report}/>}
      {memory && report.runs.map((r,i) => <article key={i}>
        <strong>{i+1}. {labels[i]} · {names[r.status]}</strong>
        <p>{advice(r)}</p>
        <ModelMemory metrics={r.metrics}/>
        <RunStats data={r}/>
      </article>)}
      {memory && result?.current && <article><strong>{labels[(result.index || 1)-1]} · {names[result.current.phase || '']}</strong>
        <RunStats data={result.current}/></article>}
    </section>
    {report && !memory && <section className="surface form-section">
      <h2>Серия · {report.profile}</h2>
      <div className="lab-series">{sequence.map((name,i) => {
        const r = report.runs[i];
        return <button key={i} className="button subtle" aria-pressed={focus != null && focus === r}
          disabled={!r} onClick={() => setIndex(i)}>{i+1}. {name}<small>{r
            ? names[r.status] + ' · ' + sec(r.metrics.total_ms) + ' · VRAM ' + size(r.metrics.peak_vram)
            : result?.index === i+1 && busy ? 'Выполняется' : '—'}</small></button>;
      })}</div>
      {busy && index >= 0 && <button className="text-button" onClick={() => setIndex(-1)}>Показать текущий этап</button>}
      {focus && <RunStats data={focus} expanded/>}
    </section>}
    {latest && <section className="surface form-section"><h2>Последняя генерация · вне серии</h2><RunStats data={latest} expanded/></section>}
  </div>;
}

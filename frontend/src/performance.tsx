import { useEffect, useState } from 'react';
import { Download, Gauge, Play, Square } from 'lucide-react';
import { request } from './api';
import { ModelSelect, useRun } from './labTools';
import type { Run } from './labTools';
import type { Config } from './imageLab';

type Point = [number, number | null, number, number | null, number | null, string];
export type Reading = {
  status: string; phase?: string; kind?: string; reason?: string; release_blocked?: boolean; metrics: Partial<Record<'detect_ms'|'scene_ms'|'detail_ms'|'peak_scene_vram'|'peak_detail_vram'|'min_free'|'low_ms'|'vram_total'|'ram_total'|'graph_ms'|'release_ms'|'engine_ms'|'switch_ms'|'after_free'|'ttft_ms'|'tokens_s'|'load_ms'|'total_ms'|'peak_vram'|'peak_face'|'peak_encode'|'peak_sample'|'peak_decode'|'queue_ms',number>> & {warm?: boolean; critical_first?: boolean};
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
  starting: 'Запуск', checking: 'Проверка', loading: 'Загрузка', generating: 'Ответ', rendering: 'Выполнение графа',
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
    {m.after_free != null && <small>Свободно после теста {size(m.after_free)}</small>}
    {d.kind === 'text' && <small>Первый токен {sec(m.ttft_ms)} · {m.tokens_s ?? '—'} ток/с · загрузка {sec(m.load_ms)}
      {m.warm != null && (m.warm ? ' · уже в памяти' : ' · без загруженной модели')}</small>}
    {!!trace.length && <details open={expanded || undefined}>
      <summary>Графики и этапы</summary>
      <div className="lab-plots">
        <Chart data={d} col={1} label="Видеопамять" max={m.vram_total || 1}
          threshold={limit && m.vram_total ? m.vram_total - limit : undefined}/>
        <Chart data={d} col={2} label="Оперативная память" max={m.ram_total || 1}/>
        <Chart data={d} col={3} label="Загрузка GPU" max={100}/>
        <Chart data={d} col={4} label="Температура GPU" max={110}/>
      </div>
      <small>Показатели всей системы. Замеры примерно каждые 250 мс. Разрывы означают пропуски.</small>
      {!!d.stages?.length && <ol className="lab-timeline">{d.stages.map(([ms, name],i) =>
        <li key={i}><time>{sec(ms)}</time>{names[name] || name}</li>)}</ol>}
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

export function Performance({ visible, blocked, refresh, selected, latest }: {
  visible: boolean; blocked: boolean; refresh: () => void; selected?: string|null; latest?: Reading;
}) {
  const [config, setConfig] = useState<Config>();
  const [id, setId] = useState('');
  const [model, setModel] = useState('');
  const [issue, setIssue] = useState('');
  const [index, setIndex] = useState(-1);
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
  const focus = index >= 0 ? report?.runs[index] : result?.current || report?.runs.at(-1);
  return <div className="lab-performance">
    <section className="surface form-section">
      <h2><Gauge size={18}/> Тест производительности</h2>
      <p className="muted fine">Два ответа Ollama, два изображения с Seed 42 и возврат к тексту. Используются нейтральные задания. PNG останутся в Tests/Images.</p>
      <div className="form-grid">
        <ModelSelect value={model} set={setModel} disabled={busy} selected={selected}/>
        <label>Сохранённая модель изображений<select disabled={busy || !config} value={id} onChange={e => setId(e.target.value)}>
          {Object.entries(config?.models || {}).map(([key,m]) => <option key={key} value={key}>
            {m.display_name || m.components.checkpoint || m.components.diffusion_model}</option>)}
        </select></label>
      </div>
      {binding ? <small>{config?.profiles[binding.profile]?.label} · {names[binding.memory_mode || 'gpu']} · {binding.defaults.width || config?.profiles[binding.profile]?.defaults.width} × {binding.defaults.height || config?.profiles[binding.profile]?.defaults.height}</small>
        : <small>Сначала сохраните конфигурацию на вкладке «Изображения».</small>}
      {(issue || series.error) && <div className="lab-alert" role="alert">{issue || series.error}</div>}
      <div className="actions">
        {series.active ? <button className="button subtle" onClick={() => void series.cancel()}><Square size={16}/>Остановить серию</button> :
          <button className="button primary" disabled={!binding || !model || blocked || busy || !!issue} onClick={() => {
            setIndex(-1); void series.start('/lab/benchmark', { model, binding, allow_ram: allowRam });
          }}><Play size={16}/>Запустить тестирование</button>}
        {result && <strong>{busy ? 'Этап ' + (result.index || 1) + ' из 5' : names[result.status]}</strong>}
      </div>
      {report && !busy && <ReportExport report={report}/>}
    </section>
    {report && <section className="surface form-section">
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

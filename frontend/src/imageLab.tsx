import { ImagePicker, useImageConfig, savePick, type Picks } from './imagePicker';
import { LoraPanel, useLoras, type LoraCatalog } from './loras';
import { DiscussPhoto } from './reactions';
import { useEffect, useRef, useState } from 'react';
import { Bookmark, Download, FileUp, Images, Library, Plus, RefreshCw, Save, SlidersHorizontal, Sparkles, Square } from 'lucide-react';
import { ReportExport, RunStats } from './performance';
import type { Reading, Report } from './performance';
import { names, validNames, type Recipe } from './gallery';
import { defaults as faceDefaults, readPhoto, detailParams, FaceComparison, readScene, type Detail } from './faceDetail';
import { initialCrop, type Crop, type FaceFile } from './faceCrop';
import { ReferenceInput, strength, type Reference } from './reference';
import { ModelNote } from './modelNote';
import { ModelWizard } from './modelWizard';
import { PromptLibrary, useArchive, type PromptText } from './promptLibrary';
import { PromptHelper, usePrompt } from './promptHelper';
import { useRun } from './labTools';
import { EmptyFrame, FrameChoices, StudioModes, type Studio } from './studio';
import { API, request } from './api';

type Values = Record<string, string | number>;
type Model = { display_name?: string; memory_mode?: string; prompt_style?: string; profile: string; components: Record<string, string>; defaults: Values };
type Models = Record<string, Model>;
type Profile = { label: string; style: string; defaults: Values; slots: Record<string, string> };
export type Config = {
  loras?: LoraCatalog;
  picks?: Picks; picks_error?: string;
  notes?: Record<string, string>; notes_error?: string;
  face_files?: FaceFile[]; models: Models; profiles: Record<string, Profile>;
  constraints: Record<string, { type: string; min: number; max: number; step: number; choices: string[] }>;
  groups: { directory: string; incomplete?: boolean; files: { name: string; bytes: number | null }[] }[];
};
type Test = Reading & { gallery_warning?:boolean; original?: string; detected_crop?: Crop; pass_name?: string; report?: Report; id: string; status: string; phase: string; steps?: number[]; error?: string; image?: string;
  metrics: { total_ms?: number; peak_vram?: number; peak_ram?: number; estimated_mib?: number } };
const labels: Record<string, string> = { checkpoint: 'Checkpoint', diffusion_model: 'Модель диффузии',
  text_encoder: 'Текстовый энкодер', vae: 'VAE', width: 'Ширина', height: 'Высота', steps: 'Шаги', cfg: 'CFG',
  seed: 'Seed', sampler: 'Сэмплер', scheduler: 'Планировщик', clip_skip: 'Слой CLIP' };
const stages: Record<string, string> = { waiting_vram: 'Ожидание освобождения видеопамяти', queued: 'Ожидание в очереди', starting: 'Подготовка', comfy_start: 'Запуск ComfyUI',
  detecting: 'Поиск лица на сцене', preparing_patch: 'Подготовка области лица', compositing: 'Сохранение обработанного кадра',
  face_check: 'Проверка файлов IP-Adapter и CLIP Vision', checking: 'Проверка компонентов и памяти', rendering: 'Генерация', saving: 'Получение PNG',
  releasing: 'Освобождение памяти', cancelled: 'Тест остановлен', failed: 'Тест не завершён', completed: 'Изображение готово' };
const endpoint = '/lab/images';
const gib = (n?: number) => n == null ? '—' : (n / 1024).toFixed(1) + ' ГиБ';
const nameOf = (model: Model) => model.display_name || model.components.checkpoint || model.components.diffusion_model;
const noPrompt = (values: Values) => Object.fromEntries(Object.entries(values)
  .filter(([k, v]) => !['positive', 'negative'].includes(k) && (k !== 'seed' || v !== '')));

export function ImageLab({ visible, blocked, refresh, selectedText, onReading, studio }: {
  studio?: Studio;
  selectedText?: string | null; onReading?: (r: Reading) => void; visible: boolean; blocked: boolean; refresh: () => void }) {
  const [config, setConfig] = useImageConfig();
  const view = studio?'studio':'lab';
  const [wizard, setWizard] = useState<Config>();
  const [advanced, setAdvanced] = useState(!studio);
  const simple = !!studio && !advanced;
  const output = studio ? '/studio/images' : endpoint;
  const folder = studio ? 'Media\\Studio' : 'Tests\\Images';
  const [saveRecipe,setSaveRecipe] = useState(!!studio);
  const [characters,setCharacters] = useState('');
  const [requiredPhoto,setRequiredPhoto] = useState<Recipe>();
  const [last, setLast] = useState<{body: object; memory: string; scene: string; idea?:string; characters: string[]}>();
  const [modelId, setModelId] = useState('');
  const [profileId, setProfileId] = useState('');
  const [files, setFiles] = useState<Record<string, string>>({});
  const loras = useLoras(profileId, files.checkpoint || files.diffusion_model, config?.loras);
  const [params, setParams] = useState<Values>({});
  const [prompt, setPrompt] = useState('');
  const [negative, setNegative] = useState('');
  const [memory, setMemory] = useState('gpu');
  const [displayName, setDisplayName] = useState('');
  const [style, setStyle] = useState('auto');
  const image = useRun<Test>(refresh);
  const { active, result } = image;
  const archive = useArchive(visible);
  const [linked,setLinked] = useState<Pick<PromptText,'scene'|'original'>>({});
  const helper = usePrompt(refresh, profileId, style, JSON.stringify([modelId, files]), archive, !!studio);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { if (result) onReading?.(result); }, [result, onReading]);
  const [reference, setReference] = useState<Reference>();
  const [tiled, setTiled] = useState(false);
  const [cpuEncoder, setCpuEncoder] = useState(false);
  const [bf16, setBf16] = useState(false);
  const [usedModel, setUsedModel] = useState('');
  const [usedScene, setUsedScene] = useState<Detail['scene']>();
  const [usedSeed, setUsedSeed] = useState(0);
  const [usedPrompt, setUsedPrompt] = useState<PromptText>();
  const [library, setLibrary] = useState<'browse' | PromptText>();
  const [pendingFace, setPendingFace] = useState<PromptText['face']>();
  const input = useRef<HTMLInputElement>(null);
  const profile = config?.profiles[profileId];
  const disabled = busy || image.busy || helper.run.busy;

  function select(data: Config, id: string, graph?: string) {
    const model = data.models[id];
    const key = graph || model?.profile || Object.keys(data.profiles)[0];
    if (key !== profileId) {
      setReference(undefined);
      if (requiredPhoto?.manual) setPrompt('');
      setRequiredPhoto(undefined);
    }
    setTiled(false); setCpuEncoder(false); setBf16(false);
    loras.reset();
    setModelId(id); setProfileId(key); setFiles(model?.components || {});
    setParams({ ...noPrompt(data.profiles[key].defaults), ...model?.defaults, seed: model?.defaults.seed ?? '' });
    setMemory(model?.memory_mode || 'gpu'); setDisplayName(model?.display_name || '');
    setStyle(model?.prompt_style || 'auto'); setError(''); setNote('');
  }
  async function perform(action: () => Promise<void>) {
    setBusy(true); setError(''); setNote('');
    try { await action(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function load(preferred?: string) {
    const data = await request<Config>(endpoint);
    setConfig(data);
    const recent = data.picks?.last[view];
    select(data, preferred ?? (recent && Object.hasOwn(data.models,recent) ? recent : Object.keys(data.models)[0] ?? ''));
  }
  useEffect(() => {
    if (!visible || busy) return;
    if (!config) {
      if (studio && selectedText) helper.setModel(selectedText);
      void perform(() => load());
    }
    else if (studio) void perform(async () => {
      const updated = await request<Config>(endpoint);
      setConfig(updated);
      if (!modelId || JSON.stringify(config.models[modelId]) !== JSON.stringify(updated.models[modelId])) {
        select(updated, updated.models[modelId] ? modelId : Object.keys(updated.models)[0] ?? '');
        if (modelId) setNote('Модели изменились. Проверьте выбранную конфигурацию перед запуском.');
      }
    });
  }, [visible]);

  if (!visible) return null;
  const alert = error && <div className="lab-alert" role="alert">{error}</div>;
  if (!profile || !config) return <>{alert}{busy ? <p>Проверяем библиотеку…</p> :
    <button className="button subtle" onClick={() => void perform(() => load())}>Повторить</button>}</>;
  const data = config;
  const selected = Object.entries(profile.slots).map(([key, folder]) => {
    const options = data.groups.find(g => g.directory === folder)?.files.filter(f => f.bytes && /\.safetensors$/i.test(f.name)) || [];
    return { key, options, file: options.find(f => f.name === files[key]) };
  });
  const mainSlot = profile.slots.checkpoint ? 'checkpoint' : 'diffusion_model';
  const noteKey = files[mainSlot] && profile.slots[mainSlot] + '/' + files[mainSlot].replaceAll('\\', '/');
  const faceMode = reference?.mode === 'face';
  const detail = faceMode && reference.detail.mode !== 'single' ? reference.detail : undefined;
  const manual = detail?.mode === 'manual';
  const plusFace = detail?.adapter === 'plus_face';
  const faceFiles = (config.face_files ?? []).filter(file => !file.optional || plusFace);
  const faceReady = !faceMode || (faceFiles.length === (plusFace ? 4 : 3) && faceFiles.every(file => file.ok));
  const ready = selected.every(row => row.file);
  const available = !studio || !!data.models[modelId];
  const valid = !studio || Object.entries(params).every(([key, value]) => {
    const rule = data.constraints[key];
    if (value === '') return key === 'seed';
    if (rule.type === 'choice') return rule.choices.includes(String(value));
    return Number(value) >= rule.min && Number(value) <= rule.max &&
      (rule.type === 'float' || Number(value) % (rule.step || 1) === 0);
  });
  const restore = studio?.restore && 'recipe' in studio.restore ? studio.restore : undefined;
  const referenceId = studio?.restore && 'referenceId' in studio.restore ? studio.restore.referenceId : '';
  const matching = restore && Object.entries(data.models).find(([,model]) =>
    model.profile === restore.recipe.binding.profile && Object.keys(data.profiles[model.profile].slots)
      .every(slot=>model.components[slot]===restore.recipe.binding.components[slot]));
  function restoreFrame() {
    if (!restore || !matching || !studio || disabled) return;
    const {recipe,variation}=restore;
    const {positive, negative, ...settings}=recipe.params;
    const defaults=data.profiles[matching[1].profile].defaults;
    if (Object.keys(settings).some(key=>!Object.hasOwn(defaults,key) || !data.constraints[key])) {
      setError('Параметры кадра несовместимы с текущим профилем.');return;
    }
    if (recipe.memory!=='gpu' && !window.confirm('Разрешить размещение весов в RAM для этого кадра?'+
      (recipe.cpu_encoder?' Текстовый энкодер будет работать на CPU.':''))) return;
    select(data,matching[0]);
    loras.reset(recipe.loras);
    setAdvanced(true); setStyle(recipe.binding.prompt_style || 'auto');
    setTiled(recipe.tiled_vae); setCpuEncoder(recipe.cpu_encoder); setBf16(recipe.bf16); setMemory(recipe.memory);
    setParams({...noPrompt(defaults),...settings,seed:variation?'':settings.seed});
    setLinked({scene:recipe.scene||undefined,original:recipe.idea||undefined});
    setPrompt(positive); setNegative(negative||''); setCharacters(restore.characters.join(', '));
    helper.setMode('original'); helper.setApplied(false);
    setReference(undefined); setPendingFace(undefined); setRequiredPhoto(recipe.reference?recipe:undefined);
    studio.dismiss();
    setNote(variation?'Вариация подготовлена. При запуске будет выбран случайный Seed.':'Параметры кадра восстановлены. Проверьте их перед запуском.');
  }
  const canSubmit = loras.ready && !referenceId && !restore && !requiredPhoto && (!studio || !saveRecipe || validNames(characters)) && available && valid && ready && faceReady && !blocked && !disabled && (!detail || !!detail.prompt.trim()) &&
    (manual ? !!detail.scene : !!prompt.trim() && helper.ready);
  const originalUrl = result?.original ? API + output + '/' + result.original : '';
  const resultUrl = result?.image ? API + output + '/' + result.id : undefined;
  const repeatUrl = originalUrl || resultUrl;
  async function repeat() {
    if (!repeatUrl || !reference) return;
    await perform(async () => {
      const scene = await readScene(repeatUrl, result?.detected_crop);
      setReference({...reference, mode:'face', detail:{...reference.detail,mode:'manual',scene}});
      setParams({...params,seed:usedSeed});
      setNote('Исходная сцена и Seed выбраны. Проверьте овал и нажмите «Обработать лицо».');
      requestAnimationFrame(() => document.querySelector('.face-oval')?.scrollIntoView({block:'center'}));
    });
  }
  const bytes = loras.bytes + selected.reduce((n, row) => n + (row.file?.bytes || 0), 0);
  const tags = (style === 'auto' ? profile.style : style) === 'tags';
  const binding: Model = { display_name: displayName.trim(), memory_mode: memory, prompt_style: style, profile: profileId, components: files, defaults: noPrompt(params) };
  const allowEncoder = memory !== 'gpu' && !!profile.slots.text_encoder;
  const allowBf16 = memory !== 'gpu' && ['krea2', 'krea2_turbo'].includes(profileId);
  const hasNegative = 'negative' in profile.defaults;

  function snapshot(seed?: number): PromptText {
    const settings = Object.fromEntries(Object.entries(params).filter(([key,value]) =>
      key!=='seed' && value!=='' && key in labels && key in data.constraints));
    const model = files[mainSlot]?.split(/[\\/]/).pop() || '';
    return {...linked, generation:{profile:profileId,model,params:settings}, positive:prompt, negative:hasNegative ? negative : '', seed,
      face:detail ? {prompt:detail.prompt, negative:detail.negative} : undefined};
  }
  function resume(scene:string, original?:string) {
    if ((helper.scene || helper.dialog.message || helper.versions.length) &&
        !window.confirm('Открыть описание и начать новое обсуждение? Текущие реплики и варианты в сессии будут очищены.')) return;
    helper.resume(scene, original);
    setLibrary(undefined);
  }
  function applyPrompt(text: PromptText, settings=false) {
    const extra = settings && text.generation?.profile===profileId
      ? Object.fromEntries(Object.entries(text.generation.params).filter(([key])=>Object.hasOwn(params,key))) : {};
    if ((settings || prompt || negative || (text.face && reference)) &&
        !window.confirm((settings ? 'Заменить текст и параметры генерации? Выбор модели сохранится.' : 'Заменить текущие поля сохранённым промтом?') +
          (text.seed !== undefined ? ' Будет также подставлен Seed ' + text.seed + '.' : ''))) return;
    helper.setMode('original'); helper.setApplied(false);
    setLinked({scene:text.scene,original:text.original}); setCharacters('');
    setPrompt(text.positive); setNegative(text.negative);
    setParams({...params, ...extra, seed:text.seed??params.seed});
    setPendingFace(reference ? undefined : text.face);
    if (reference && text.face) {
      setReference({...reference, detail:{...reference.detail, prompt:text.face.prompt, negative:text.face.negative}});
    }
    setLibrary(undefined);
    setNote('Промт подставлен.' + (text.face && !detail
      ? ' Чтобы использовать текст для лица, выберите референс SDXL и режим «Лицо → Два прохода».' : ''));
  }
  function changeReference(next?: Reference) {
    if (next && requiredPhoto?.reference) {
      const {reference:mode,strength,detail,manual}=requiredPhoto;
      if (mode==='face' && Math.min(next.width,next.height)<32) {
        setError('Выберите референс не меньше 32 пикселей по каждой стороне.');return;
      }
      setError('');
      setReference({...next,mode,frameStrength:strength??45,faceStrength:strength??60,
        detail:detail?{...detail,mode:manual?'manual':'auto',sceneStrength:strength??25}:{...next.detail,mode:'single'}});
      setRequiredPhoto(undefined); setPendingFace(undefined);
    } else if (next && pendingFace) {
      setReference({...next, detail:{...next.detail, prompt:pendingFace.prompt, negative:pendingFace.negative}});
      setPendingFace(undefined);
    } else setReference(next);
  }
  async function save(models: Models, id: string) {
    await request(endpoint, 'PUT', { models });
    await load(id);
    if (config?.picks && id) await savePick({id,view});
    setNote('Настройки моделей сохранены.');
  }
  function importConfig(file: File) {
    void perform(async () => {
      if (file.size > 1048576) throw new Error('Допустим файл JSON до 1 МиБ.');
      let parsed;
      try { parsed = JSON.parse(await file.text()); } catch { throw new Error('Не удалось прочитать JSON.'); }
      const models = parsed?.models;
      if (!models || typeof models !== 'object' || Array.isArray(models) || !Object.keys(models).length)
        throw new Error('В файле нет списка models. Выберите конфигурацию Velvet.');
      const ids = Object.keys(models);
      if (ids.some(id => ['balanced', 'conserve'].includes(models[id]?.memory_mode)) &&
          !window.confirm('Настройки из файла разрешают перенос весов в RAM. Импортировать с этим разрешением?')) return;
      if (ids.some(id => Object.prototype.hasOwnProperty.call(data.models, id)) && !window.confirm('Заменить настройки с совпадающими идентификаторами?')) return;
      await save({ ...data.models, ...models }, ids[0]);
    });
  }
  function submit() {
    const seed = params.seed === '' ? crypto.getRandomValues(new Uint32Array(1))[0] : Number(params.seed);
    setError(''); setNote(''); setUsedSeed(seed);
    const used = manual ? undefined : snapshot(seed);
    if (used?.scene) archive.record(used);
    setUsedPrompt(used);
    setUsedScene(manual ? detail.scene : undefined);
    setUsedModel([nameOf(binding), profile?.label, ...loras.active.map(a=>'LoRA '+a.name+' × '+a.strength), tags ? 'Теги' : 'Связное описание',
      detail ? (manual ? 'Готовая сцена' : 'Сцена ' + detail.sceneStrength + ' %') + ' · Лицо ' + detail.strength + ' %' :
        reference && (faceMode ? 'Лицо · IP-Adapter ' : 'Референс ') + strength(reference) + ' %', plusFace && 'Plus Face', tiled && 'VAE по частям',
      allowEncoder && cpuEncoder && 'Энкодер на CPU', allowBf16 && bf16 && 'BF16'].filter(Boolean).join(' · '));
    const metadata = {characters:names(characters),scene:manual?'':linked.scene||'', ...(!manual && linked.original ? {idea:linked.original} : {})};
    const body = { binding, ...(loras.active.length ? {loras:loras.active} : {}),
      allow_ram: memory !== 'gpu',
      ...(reference && profileId === 'illustrious' ? { reference: {
        data: reference.url.split(',')[1], mode:reference.mode, strength:strength(reference),
        ...(faceMode ? {crop:reference.crop} : {}) } } : {}),
      ...(detail ? {detail:detailParams(detail)} : {}),
      tiled_vae: tiled, cpu_encoder: allowEncoder && cpuEncoder, bf16: allowBf16 && bf16,
      params: { ...params, seed, positive: manual ? detail.prompt : prompt, ...(hasNegative ? { negative } : {}) } };
    setLast(undefined);
    void image.start(output, saveRecipe ? {...body, gallery:metadata} : body,
      studio ? () => setLast({body, memory, ...metadata}) : undefined);
  }
  const action = active ? <button className="button subtle" type="button" disabled={busy || image.cancelling}
            onClick={() => void image.cancel()}>
            <Square size={15}/>{image.cancelling ? 'Останавливаем генерацию…' : 'Остановить генерацию'}</button>
            : <button className="button primary" disabled={!canSubmit}>
              <Sparkles size={16}/>{manual ? 'Обработать лицо' : detail ? 'Создать сцену и обработать лицо' : 'Создать изображение'}</button>;
  const format = <label>Формат промта<select value={style} disabled={disabled} onChange={e => setStyle(e.target.value)}>
          <option value="auto">Авто · {profile.style === 'tags' ? 'теги' : 'связное описание'} по профилю</option>
          <option value="tags">Теги</option><option value="natural">Связное описание</option>
        </select></label>;
  const parameters = <>
        <div className="form-grid">
          {Object.entries(params).map(([key, value]) => {
            if (!advanced && !['width','height','steps','seed'].includes(key)) return null;
            if (manual && ['width','height'].includes(key)) return null;
            const c = data.constraints[key];
            return <label key={key}>{labels[key]}
              {c.type === 'choice' ? <select disabled={disabled} value={value} onChange={e => setParams({ ...params, [key]: e.target.value })}>
                {c.choices.map(v => <option key={v}>{v}</option>)}</select>
                : <input type="number" disabled={disabled} min={c.min} max={c.max} required={key !== 'seed'}
                  step={c.type === 'float' ? 'any' : c.step} placeholder={key === 'seed' ? 'Случайный' : ''}
                  value={value} onChange={e => setParams({ ...params, [key]: e.target.value === '' ? '' : e.target.valueAsNumber })}/>}
            </label>;
          })}
        </div>
        <details className="lab-tuning">
          <summary>Как влияют настройки</summary>
          <small><b>Ширина и высота.</b> Пропорции задают форму кадра. Больше пикселей обычно требуют больше времени и видеопамяти.</small>
          <small><b>Шаги.</b> Число уточнений изображения. Дополнительные шаги замедляют генерацию и не всегда улучшают детали.</small>
          <small><b>Seed.</b> Задаёт начальный шум. Для сравнения закрепите число и меняйте по одному параметру. Пустое поле даёт случайный вариант.</small>
          <small><b>Профиль графа.</b> Определяет способ загрузки модели и набор компонентов. Checkpoint может содержать всё сразу. Для раздельных моделей нужны энкодер текста и VAE, который превращает результат в картинку.</small>
          <small><b>Формат промта.</b> Помощник подготовит теги или связный текст. Уже введённый промт останется прежним.</small>
          <small><b>CFG.</b> Усиливает влияние описания. Слишком высокое значение может исказить цвета и контуры. В некоторых профилях фиксировано.</small>
          <small><b>Слой CLIP.</b> Определяет, с какого слоя энкодера берётся представление текста. Для CLIP skip 2 выберите −2, если профиль поддерживает этот параметр.</small>
          <small><b>Сэмплер и планировщик.</b> Первый задаёт способ удаления шума, второй распределяет уровни шума по шагам. Оба меняют детали даже при одинаковом Seed.</small>
          <small><b>Размещение весов.</b> Перенос части модели в RAM освобождает VRAM и может замедлить генерацию. Низкая точность весов часто уменьшает размер файла. Пиковое потребление зависит и от вычислений.</small>
        </details>
  </>;
  const preset = { ...profile.defaults, ...data.models[modelId]?.defaults };
  const size = {width: Number(params.width), height: Number(params.height)};
  const queuePosition = studio ? studio.queue.findIndex(job => job.id === active) + 1 : 0;
  const sameDiscussion=!!usedPrompt?.scene && usedPrompt.scene===helper.scene && helper.mode!=='original';
  const showFields = !simple || helper.mode === 'original' || helper.applied || !!prompt;
  const memoryLabel = (value: string) => value === 'gpu' ? 'Только GPU' : value === 'balanced' ? 'GPU и RAM' : 'Экономия VRAM с RAM';
  return <div className="image-lab">
    {studio ? <StudioModes configure={studio.configure} advanced={advanced} change={setAdvanced}/> :
    <div className="lab-selector surface">
      <ImagePicker data={data} view="lab" value={modelId} disabled={disabled} select={id=>select(data,id)}/>
      <button className="button subtle" disabled={disabled} onClick={() => void perform(async () => {
        setWizard(await request<Config>(endpoint));
      })}><Plus size={16}/>Добавить модель</button>
      <input hidden ref={input} type="file" accept=".json,application/json" onChange={e => {
        const f = e.target.files?.[0]; if (f) importConfig(f); e.target.value = '';
      }} />
      <button className="button subtle" disabled={disabled} onClick={() => input.current?.click()}><FileUp size={16}/>Импорт JSON</button>
      <button className="button subtle" disabled={disabled} onClick={() => void perform(async () => {
        const updated = await request<Config>(endpoint); setConfig(updated); setNote('Список файлов обновлён.');
      })}><RefreshCw size={16}/>Обновить файлы</button>
      {data.notes_error ? <small className="muted">{data.notes_error}</small> : noteKey &&
        <ModelNote key={noteKey} file={noteKey} text={data.notes?.[noteKey] || ''}
          saved={notes => setConfig(current => current && {...current, notes})}/>}
    </div>}
    {referenceId && studio && <section className="surface form-section">
      <h2>Референс из Галереи</h2>
      <div className="actions">
        <img src={API+'/gallery/'+referenceId+'/thumbnail'} alt="Кадр из Галереи" width={80} height={80} style={{objectFit:'contain'}}/>
        <p>Выберите готовую модель Illustrious / SDXL. Кадр заменит текущий референс.</p>
        <button className="button primary small" disabled={disabled||profileId!=='illustrious'||!available||!ready}
          onClick={()=>void perform(async()=>{
            const photo=await readPhoto(API+'/studio/images/'+referenceId,16000000).catch(()=>{
              throw new Error('Проверьте доступ к кадру. Для референса нужен PNG до 8 МиБ.');
            });
            setReference({...photo,mode:'frame',detail:faceDefaults,frameStrength:45,faceStrength:60,crop:initialCrop(photo)});
            setPendingFace(undefined); setRequiredPhoto(undefined); setAdvanced(true); studio.dismiss();
            setNote('Референс добавлен. Проверьте силу влияния и промт перед запуском.');
          })}>Применить референс</button>
        <button className="button subtle small" disabled={disabled} onClick={studio.dismiss}>Отменить перенос</button>
      </div>
    </section>}
    {restore && studio && <section className="surface form-section">
      <h2>{restore.variation?'Вариация из Галереи':'Повтор из Галереи'}</h2>
      <p className="model-file">{restore.recipe.params.positive}</p>
      <small>{restore.recipe.binding.components.checkpoint || restore.recipe.binding.components.diffusion_model}
        {' · '}{memoryLabel(restore.recipe.memory)} · Seed {restore.variation?'случайный':restore.recipe.params.seed}</small>
      <small>{matching?'Заменить текущий промт, референс и параметры редактора? Генерация запустится только по вашей команде.':
        'Нужна сохранённая модель с тем же профилем и файлами. Добавьте её в «Тестирование ИИ».'}</small>
      <div className="actions">
        <button className="button primary small" disabled={disabled||!matching} onClick={restoreFrame}>Применить параметры</button>
        <button className="button subtle small" onClick={studio.dismiss}>Отменить перенос</button>
      </div>
    </section>}
    {note && <div className="lab-feedback" role="status">{note}</div>}
    <form className="image-grid" onKeyDown={e => {
      if (studio && e.key === 'Enter' && e.target instanceof HTMLInputElement && ['text','number'].includes(e.target.type)) e.preventDefault();
    }} onSubmit={e => { e.preventDefault(); if (canSubmit) submit(); }}>
      <div className="image-left">
        <section className="surface lab-options">
          {studio && <>
            <ImagePicker data={data} view="studio" value={modelId} disabled={disabled||!available} select={id=>select(data,id)}/>
            {!available || !ready ? <div className="lab-alert">
              {available ? 'Не найдены компоненты модели.' : 'Сначала добавьте модель и сохраните её настройки.'}
              {' '}<button type="button" className="text-button" onClick={studio.configure}>Открыть «Тестирование ИИ»</button>
            </div> : <small className="muted">{profile.label} · {tags ? 'Теги' : 'Связное описание'} · {memoryLabel(memory)}</small>}
            {noteKey && data.notes?.[noteKey] && <details className="lab-tuning">
              <summary>Заметка о модели</summary><p className="model-file">{data.notes[noteKey]}</p>
            </details>}
            {!manual && <FrameChoices size={size} disabled={disabled}
              preset={{width:Number(preset.width),height:Number(preset.height)}} set={next => setParams({...params,...next})}/>}
            {advanced && <><h2><SlidersHorizontal size={17}/>Параметры кадра</h2>{format}{parameters}</>}
            {simple && <small className="muted">Шаги · {params.steps} · Seed {params.seed === '' ? 'случайный' : params.seed}
              {params.cfg !== undefined && ' · CFG ' + params.cfg}
              {tiled && ' · VAE по частям'}{cpuEncoder && ' · Энкодер на CPU'}{bf16 && ' · BF16'}</small>}
          </>}
          <h2><Images size={18}/>Сцена</h2>
          {!manual && <><PromptHelper simple={simple} helper={helper} save={setLibrary} disabled={disabled} selected={selectedText} canNegate={hasNegative}
            apply={draft => {
              if ((prompt || negative) && !window.confirm('Заменить текущие поля промта подготовленным текстом?')) return;
              setLinked(helper.description); setCharacters(helper.characters.join(', '));
              setPrompt(draft.positive); setNegative(draft.negative || ''); helper.setApplied(true);
            }}/>
          {showFields && <label>Промт · {tags ? 'теги' : 'описание'}
            <textarea required value={prompt} maxLength={4096} rows={3} disabled={disabled} placeholder="Опишите изображение…"
              onChange={e => { if (!e.target.value.trim()) setLinked({}); setPrompt(e.target.value); }}/></label>}</>}
          {(!simple || !!negative || manual) && (hasNegative ? <label>Негативный промт<textarea rows={2} maxLength={4096} placeholder="Необязательно"
            disabled={disabled} value={negative} onChange={e => setNegative(e.target.value)}/></label>
            : <span className="fine muted">В этом графе CFG равен 1. Негативный промт отключён.</span>)}
          {!manual && <div className="reference-actions">
            <button type="button" className="button subtle small" disabled={disabled}
              onClick={() => setLibrary('browse')}><Library size={15}/>Мои промты</button>
            <button type="button" className="button subtle small" disabled={disabled || !prompt.trim() || (!!detail && !detail.prompt.trim())}
              onClick={() => setLibrary(snapshot(params.seed === '' ? undefined : Number(params.seed)))}>
              <Bookmark size={15}/>Сохранить промт</button>
            {(!studio || helper.mode === 'original') && <button type="button" className="text-button" disabled={disabled} onClick={() => {
              setLinked({});
              setPrompt(tags ? 'mountain landscape, red cabin, pine trees, sunrise, soft light'
                : 'A small red cabin among pine trees in the mountains at sunrise, soft light.');}}>Пример сцены</button>}
          </div>}
          {requiredPhoto && <div className="lab-alert">Выберите референс заново{requiredPhoto.reference==='face'?' и проверьте выделение лица':''}{requiredPhoto.manual?', затем добавьте готовую сцену':''}.
            {!requiredPhoto.manual && <button className="text-button" type="button" onClick={()=>setRequiredPhoto(undefined)}>Продолжить без референса</button>}
            {requiredPhoto.manual && <button className="text-button" type="button" onClick={()=>{setRequiredPhoto(undefined);setPrompt('');}}>Сбросить обработку лица</button>}
          </div>}
          {(!simple || reference || requiredPhoto) && (profileId === 'illustrious'
            ? <ReferenceInput value={reference} set={changeReference} width={Number(params.width)}
              height={Number(params.height)} resultUrl={resultUrl || originalUrl}
              files={faceFiles} refresh={() => void perform(async () => setConfig(await request<Config>(endpoint)))}
              busy={setBusy} disabled={disabled}/>
            : <small className="muted">Референс доступен в профиле Illustrious / SDXL.</small>)}
          {(!simple || !!loras.rows.length) && <LoraPanel state={loras} disabled={disabled}
            refresh={()=>void perform(async()=>setConfig(await request<Config>(endpoint)))}/>}
          {!simple && <><label>Размещение весов<select value={memory} disabled={disabled} onChange={e => {
            setMemory(e.target.value); setCpuEncoder(false); setBf16(false);
          }}>
            <option value="gpu">Только GPU</option>
            <option value="balanced">Сбалансированный · разрешить RAM</option>
            <option value="conserve">Экономия VRAM · разрешить RAM</option>
          </select></label>
          <small className="muted">{memory === 'gpu' ? 'Весам доступна только видеопамять.' :
            'ComfyUI сам распределяет веса. Целевой запас движка — ' + (memory === 'conserve' ? '1,5–2,5' : '1') + ' ГиБ.'}
            {memory === 'conserve' && ' Динамическое распределение VRAM отключено.'}
            {' '}При смене режима Velvet перезапустит свой ComfyUI. С RAM генерация может замедлиться.</small>
          {faceMode && memory === 'gpu' && <small className="lab-alert">IP-Adapter и CLIP Vision требуют дополнительной памяти.
            На 12 ГиБ VRAM рекомендуем «Экономия VRAM · разрешить RAM».</small>}
          <details className="lab-tuning">
            <summary>Память и совместимость · до смены модели</summary>
            <label className="check"><input type="checkbox" checked={tiled} disabled={disabled}
              onChange={e => setTiled(e.target.checked)}/>Декодировать VAE по частям</label>
            <small className="muted">Уменьшает размер обрабатываемой области до 512 пикселей. Возможны замедление и швы.</small>
            {!!profile.slots.text_encoder && <label className="check"><input type="checkbox"
              checked={allowEncoder && cpuEncoder} disabled={disabled || !allowEncoder}
              onChange={e => setCpuEncoder(e.target.checked)}/>Текстовый энкодер на CPU</label>}
            {['krea2', 'krea2_turbo'].includes(profileId) && <label className="check"><input type="checkbox"
              checked={allowBf16 && bf16} disabled={disabled || !allowBf16}
              onChange={e => setBf16(e.target.checked)}/>Krea 2 · вычисления BF16 при ошибке FP8</label>}
            {!!profile.slots.text_encoder && <small className="muted">Для этих экспериментальных режимов разрешите RAM.
              Расход памяти и время могут вырасти. Настройки действуют до смены модели.</small>}
          </details></>}
          {alert}
          {!studio && image.error && <div role="alert" className="lab-alert">{image.error}</div>}
          {plusFace && !faceReady && <small className="lab-alert">Проверьте файлы в разделе компонентов IP-Adapter выше.</small>}
          {!studio && <>
            <label className="check"><input type="checkbox" checked={saveRecipe} disabled={disabled}
              onChange={e=>setSaveRecipe(e.target.checked)}/>Сохранить описание и промты с тестовым кадром</label>
            <small>Модель, Seed и технические параметры сохраняются всегда. В Галерею можно добавить копию.</small>
            {action}
          </>}
        </section>
        <section className="surface image-result">
          {active && result?.pass_name && <strong>{result.pass_name === 'scene' ? '1 · Сцена' : originalUrl ? '2 · Лицо' : 'Обработка лица'}</strong>}
          {studio && <>
            <label className="check"><input type="checkbox" checked={saveRecipe} disabled={disabled}
              onChange={e=>setSaveRecipe(e.target.checked)}/>Сохранить описание и промты в Галерее</label>
            {saveRecipe ? <><label>Персонажи для Галереи<input maxLength={326} value={characters} disabled={disabled}
              onChange={e=>setCharacters(e.target.value)} placeholder="Необязательно · имена через запятую"/></label>
              {!validNames(characters) && <small className="lab-alert">До четырёх имён по 80 символов.</small>}
              <small>Промты и описание сохранятся на компьютере отдельно от истории помощника. Фото референса останется в сессии.</small>
            </> : <small>В Галерее останутся PNG, модель, Seed и технические параметры. История помощника настраивается отдельно.</small>}
            {action}
            {!valid && <small className="lab-alert">Проверьте значения параметров в расширенном режиме.</small>}
            {!active && !manual && !helper.ready && <small>Подготовьте промт и перенесите его в поля или отключите помощника для своего текста.</small>}
            {image.error && <div role="alert" className="lab-alert">{image.error}</div>}
          </>}
          <h2 aria-live="polite">{studio && result?.status === 'cancelled' ? 'Генерация остановлена' :
            studio && result?.status === 'failed' ? 'Не удалось завершить генерацию' :
            result ? stages[result.phase] || result.phase : active ? 'Ожидание' : studio ? 'Предпросмотр' : 'Результат теста'}</h2>
          {!!queuePosition && result?.phase === 'queued' && <small>Место в очереди · {queuePosition}</small>}
          {result && <small>{usedModel}</small>}
          {active && <progress aria-label="Прогресс генерации" value={result?.steps?.[0]} max={result?.steps?.[1] || 1}/>}
          {result && (!studio || active) && <RunStats data={result}/>}
          {studio && !result && !active && <EmptyFrame {...size}/>}
          {result?.gallery_warning && <small className="lab-alert">Кадр сохранён, но записать параметры Галереи не удалось.</small>}
          {studio && <small>Кадры сохраняются в Media\Studio внутри папки Velvet.</small>}
          {!studio && !active && !result && <p className="muted">Здесь появится изображение. Тестовые PNG сохраняются в Tests\Images отдельно от галереи.</p>}
          {result?.image && <>
            <a href={resultUrl} download={result.image}>
              <img src={resultUrl} alt="Результат генерации"/>
              <span><Download size={15}/> Скачать PNG</span>
            </a>
            <small>{folder}\{result.image}</small>
          </>}
          {resultUrl && usedScene && <FaceComparison before={usedScene.url} after={resultUrl} crop={usedScene.crop}/>}
          {resultUrl && originalUrl && result?.detected_crop &&
            <FaceComparison before={originalUrl} after={resultUrl} crop={result.detected_crop}/>}
          {originalUrl && result && <div className="original-scene">
            <strong>Исходная сцена сохранена</strong>
            <small>Seed {usedSeed} · {folder}\{result.original}.png</small>
            <a href={originalUrl} download={result.original + '.png'}>
              <img src={originalUrl} alt="Сцена до обработки лица"/>
              <span><Download size={15}/> Скачать исходный PNG</span>
            </a>
          </div>}
          {!active && faceMode && repeatUrl && !manual && <button type="button" className="button subtle" disabled={disabled}
            onClick={() => void repeat()}>Обработать лицо на этом кадре</button>}
          {result && !active && <small>Seed {usedSeed} · {((result.metrics.total_ms || 0) / 1000).toFixed(1)} с · Пики по системе
            VRAM {gib(result.metrics.peak_vram)} · RAM {gib(result.metrics.peak_ram)}</small>}
          {studio && resultUrl && !active && result && <DiscussPhoto disabled={disabled||blocked} source={{
            frame:result.id,preferred:helper.model||selectedText,scene:usedPrompt?.scene,positive:usedPrompt?.positive,
            negative:usedPrompt?.negative,history:sameDiscussion?helper.dialog.history:undefined,
            append:sameDiscussion?helper.dialog.appendPhoto:undefined,
            apply:manual?undefined:positive=>{
              setPrompt(positive);setLinked({scene:usedPrompt?.scene,original:usedPrompt?.original});
              if(sameDiscussion) {
                helper.remember({positive,negative});helper.setApplied(true);
              } else {helper.setMode('original');helper.setApplied(false);}
              setNote('Исправленный промт перенесён. Проверьте поля и запустите генерацию, когда будете готовы.');
            },
          }}/>}
          {studio && last && resultUrl && !active && <>
            <button type="button" className="button subtle" disabled={disabled || blocked}
              onClick={() => void image.start(output, saveRecipe ? {...last.body,
                gallery:{scene:last.scene, idea:last.idea, characters:last.characters}} : last.body)}><RefreshCw size={15}/>Повторить с теми же параметрами</button>
            <small>Повтор использует промт, модель, Seed и референсы этого кадра · {memoryLabel(last.memory)}. Текущие поля сохранятся.</small>
          </>}
          {studio && result && !active && <details className="lab-tuning">
            <summary>Подробности генерации</summary><RunStats data={result}/>
            {result.report && <ReportExport report={result.report}/>}
          </details>}
          {!active && result && <button type="button" className="text-button" disabled={disabled}
            onClick={() => setParams({...params, seed: usedSeed})}>Подставить Seed результата</button>}
          {repeatUrl && usedPrompt && <button type="button" className="button subtle" disabled={busy}
            onClick={() => setLibrary(usedPrompt)}><Bookmark size={16}/>Сохранить промт результата</button>}
          {studio && !active && result && <button type="button" className="text-button" disabled={disabled}
            onClick={() => { image.clear(); setLast(undefined); setUsedScene(undefined); setUsedPrompt(undefined); }}>
            Скрыть результат и оставить PNG на диске</button>}
          {!studio && !active && result?.report && <ReportExport report={result.report}/>}
        </section>
      </div>
      {!studio && <section className="surface lab-options">
        <h2><SlidersHorizontal size={17}/>Компоненты и параметры</h2>
        <label>Название модели<input value={displayName} maxLength={80} disabled={disabled} placeholder="По умолчанию — имя файла"
          onChange={e => setDisplayName(e.target.value)}/></label>
        <label className="check"><input type="checkbox" checked={advanced} onChange={e => setAdvanced(e.target.checked)}/>Расширенные настройки</label>
        {!advanced && <small className="model-file">{profile.label} · {files.checkpoint || files.diffusion_model || 'Файл не выбран'}
          {!ready && ' · Проверьте файлы в расширенных настройках.'}</small>}
        {advanced && <>
        <label>Профиль графа<select value={profileId} disabled={disabled} onChange={e => select(data, '', e.target.value)}>
          {Object.entries(data.profiles).map(([id, p]) => <option value={id} key={id}>{p.label}</option>)}
        </select></label>
        {format}
        {selected.map(({ key, options, file }) => <label key={key}>{labels[key]}
          <select value={files[key] || ''} required disabled={disabled} onChange={e => {
            if (key===mainSlot) loras.reset();
            setFiles({ ...files, [key]: e.target.value }); setMemory('gpu');
            setTiled(false); setBf16(false); setCpuEncoder(false);
          }}>
            <option value="" disabled>Выберите файл</option>
            {files[key] && !file && <option disabled value={files[key]}>Не найден · {files[key]}</option>}
            {options.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
          </select>
        </label>)}
        </>}
        <small className="muted">{ready ? 'Размер файлов на диске · ' + gib(bytes / 1048576) : 'Выберите все файлы. Сверка с API пройдёт при запуске.'}
          {profile.slots.checkpoint && ' · Для профиля нужны встроенные энкодеры и VAE'}</small>
        {parameters}
        <button type="button" className="button subtle" disabled={!ready || disabled} onClick={() => {
          const id = modelId || 'model_' + crypto.randomUUID();
          void perform(async () => {
            await save({ ...data.models, [id]: binding }, id);
            loras.setRows(loras.rows);
          });
        }}><Save size={16}/>Сохранить настройки модели</button>
        <small className="muted">Сохраняются название, формат, размещение весов и параметры. Тексты промтов и случайный Seed не записываются.</small>
      </section>}
    </form>
    {wizard && <ModelWizard initial={wizard} close={() => setWizard(undefined)} apply={(updated, key, components, conserve) => {
      setConfig(updated); select(updated, '', key); setFiles(components);
      setMemory(conserve ? 'conserve' : 'gpu'); setAdvanced(false); setWizard(undefined);
      setNote('Новая конфигурация готова к проверке. Чтобы добавить её в «Мои модели», нажмите «Сохранить настройки модели».');
    }}/>}
    {library && <PromptLibrary draft={library === 'browse' ? undefined : library} hasNegative={hasNegative}
      profile={profileId} archive={archive} resume={resume} apply={applyPrompt} close={message => {setLibrary(undefined); if (message) setNote(message);}}/>}
  </div>;
}

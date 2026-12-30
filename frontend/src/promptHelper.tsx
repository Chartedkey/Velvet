import { useRef, useState } from 'react';
import { AppearanceLibrary } from './appearance';
import { clean, initialPlan, ScenePlan, SceneProjects, type Details, type Plan, type Project } from './scenePlan';
import { type Ask, type Proposal, SceneDiscussion, useDiscussion } from './sceneDiscussion';
import { MessageCircle, Sparkles, WandSparkles } from 'lucide-react';
import { ModelMemory, type Placement, memoryWait, ModelSelect, useRun } from './labTools';
import type { PromptText, useArchive } from './promptLibrary';
import type { Run } from './labTools';

const modes: Record<string, string> = {
  adapt: 'Адаптация под модель', translate: 'Строгий перевод', improve: 'Улучшение · свет, ракурс и детали', creative: 'Свободная интерпретация',
};
const styles: Record<string, string> = {
  auto: 'Авто · из описания', photo: 'Фотореализм', cinematic: 'Кинематографичный', anime: 'Аниме',
  digital: 'Цифровая иллюстрация', cartoon: 'Мультяшный', semi: 'Полуреализм', custom: 'Свой стиль',
};

type Draft = { positive: string; negative?: string };

type Version = {
  scene: string; original?: string; draft: Draft; settings: string; number: number;
  options: {plan?:Plan; mode: string; art: string; customArt: string; appearance: string; outfit:string; negative: boolean; weights: boolean};
};
type Response = Run & { reason?:string; comfy_stopped?:boolean; max_model_mib?:number; draft?: Draft; proposal?: Proposal; metrics?: Placement & {continuations?: number} };

export function usePrompt(refresh: () => void, profile: string, style: string, signature: string, archive:ReturnType<typeof useArchive>, studio=false) {
  const [mode, setMode] = useState(studio ? 'adapt' : 'original');
  const [art, setArt] = useState('auto');
  const [custom, setCustom] = useState('');
  // Labels stay in the editor and are never sent to the language model.
  const labels = useRef(new Map<string,string>());
  function rememberName(text:string,name:string) {
    labels.current.set(text,name);
  }
  const [outfit,setOutfit]=useState('');
  const [appearance, setAppearance] = useState('');
  const customArt = art === 'custom' ? custom.trim() : '';
  const [scene, changeScene] = useState('');
  const [original, setOriginal] = useState<string>();
  const description = {scene, original};
  function setScene(value:string) {
    setOriginal(undefined);
    changeScene(value);
  }
  const [together,setTogether] = useState(false);
  const [plan,setPlan] = useState<Plan>(initialPlan);
  const [undo,setUndo] = useState<Project[]>([]);
  const [auto,setAuto] = useState(false);
  function accept(value:string, changes:Details) {
    if (together) {
      // Only a confirmed proposal can update the card, and never its locked fields.
      const edits = Object.fromEntries(Object.entries(changes).filter(([k])=>!plan.locked.some(key=>key===k)));
      if (plan.card) setPlan({...plan,details:{...plan.details,...edits}});
      setUndo([...undo,snapshot].slice(-10));
    }
    const first = original ?? scene;
    const source = first===value ? undefined : first;
    setOriginal(source);
    changeScene(value);
    archive.record({scene:value, original:source, positive:'',negative:''});
  }
  const [model, setModel] = useState('');
  const [negative, setNegative] = useState(false);
  const [emphasis, setEmphasis] = useState(false);
  const canWeight = profile === 'illustrious' && style !== 'natural' && mode !== 'translate';
  const weights = canWeight && emphasis;
  const [applied, setApplied] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [index, setIndex] = useState(0);
  const [asking, setAsking] = useState(false);
  const run = useRun<Response>(refresh);
  function projectSource(m:string,a:string,c:string) {
    return JSON.stringify(['together',m,a,c]);
  }
  const source = together ? projectSource(mode,art,customArt) :
    JSON.stringify([mode, model, profile, style, signature, art, customArt, appearance, outfit]);
  const activePlan=together?clean(plan):undefined;
  const settings = JSON.stringify([source, negative, weights, model, profile, style, signature, activePlan]);
  const dialog = useDiscussion(scene, accept, source, together);
  const current = versions[index];
  const stale = !!current && (current.settings !== settings || current.scene !== scene);
  const base = {profile, model, mode, style, art, custom_art: customArt, appearance:together?'':appearance,
    ...(!together && outfit.trim()?{outfit}:{}), plan:activePlan,auto_continue:auto};
  const snapshot:Project={...dialog.snapshot,...description,plan:clean(plan),mode,art,custom_art:customArt};
  function loadProject(value:Project, back=false) {
    setMode(value.mode); setArt(value.art); setCustom(value.custom_art);
    setTogether(true); setPlan(value.plan); setOriginal(value.original); changeScene(value.scene);
    dialog.setOpen(true);
    dialog.load(value,value.scene,projectSource(value.mode,value.art,value.custom_art));
    setApplied(false); run.clear();
    if (!back) {setVersions([]); setIndex(0);}
    setUndo(back?undo.slice(0,-1):[]);
  }
  function changeMethod(open:boolean,co=false) {
    if (together!==co) {
      if ((dialog.history.length||dialog.candidate||dialog.message) &&
          !window.confirm('Сменить режим и очистить текущий диалог? Основной текст останется. Карточка и участники действуют только в «Создать вместе».')) return;
      dialog.reset(); setUndo([]); setTogether(co); run.clear();
    }
    dialog.setOpen(open);
  }
  const [projectEpoch,setProjectEpoch] = useState(0);
  function newProject() {
    if (!window.confirm('Начать новую сцену? Несохранённые изменения, участники и варианты помощника будут сброшены.')) return;
    setProjectEpoch(projectEpoch+1);
    loadProject({scene:'',plan:initialPlan,mode:'adapt',art:'auto',custom_art:'',history:[],context_count:0,message:''});
  }
  function remember(draft: Draft) {
    archive.record({...description, positive:draft.positive, negative:draft.negative??''});
    const version = {...description, draft, settings,
      options: {mode, art, customArt, appearance, outfit, negative, weights,plan:activePlan}, number: (versions[0]?.number ?? 0) + 1};
    setVersions([version, ...versions].slice(0, 10));
    setIndex(0);
    setApplied(false);
  }
  function start(canNegate: boolean) {
    archive.record({...description, positive:'', negative:''});
    setAsking(false);
    void run.start('/lab/prompt', {...base, scene, negative: canNegate && negative, weights}, result => {
      if (result.draft) remember(result.draft);
    });
  }
  const canRestore = !!current && (scene !== current.scene || mode !== current.options.mode ||
    art !== current.options.art || customArt !== current.options.customArt || appearance !== current.options.appearance || outfit !== current.options.outfit ||
    JSON.stringify(activePlan)!==JSON.stringify(current.options.plan) || negative !== current.options.negative || (canWeight && weights !== current.options.weights));
  const ask: Ask = (working, discussion, receive) => {
    archive.record({...description, positive:'', negative:''});
    setAsking(true);
    const workingPlan=activePlan?.card ? {...activePlan,details:{...activePlan.details,...dialog.candidate?.changes}} : activePlan;
    void run.start('/lab/prompt', {...base, plan:workingPlan, scene: working, discussion}, result => {
      if (result.proposal) {
        if (together) {
          setUndo([...undo,snapshot].slice(-10));
          if (!scene.trim()) setScene(working);
        }
        receive(result.proposal);
      }
    });
  };
  function reset() {
    if (!window.confirm('Очистить обсуждение и варианты этой сессии? Описание, поля генерации и история на диске сохранятся.')) return;
    dialog.reset(); setUndo([]);
    setVersions([]);
    setIndex(0);
    setApplied(false);
    run.clear();
  }
  function choose(i: number) {
    setIndex(i);
    setApplied(false);
  }
  function restore() {
    if (!current || !window.confirm('Вернуть описание, внешность и настройки помощника для этого варианта? Модели и формат промта сохранятся. Текущее обсуждение будет очищено.')) return;
    const saved = current.options;
    setTogether(!!saved.plan);
    if (saved.plan) {setPlan(saved.plan);dialog.setOpen(true);}
    setUndo([]);
    setMode(saved.mode);
    setArt(saved.art);
    if (saved.art === 'custom') setCustom(saved.customArt);
    setAppearance(saved.appearance); setOutfit(saved.outfit);
    setNegative(saved.negative);
    setEmphasis(saved.weights);
    dialog.reset();
    changeScene(current.scene);
    setOriginal(current.original);
    setApplied(false);
  }
  function resume(value:string, first?:string) {
    dialog.reset(); dialog.setOpen(true);setTogether(false);setUndo([]);setPlan(initialPlan);
    if (mode==='original') setMode('adapt');
    run.clear(); changeScene(value); setOriginal(first); setApplied(false);
    setVersions([]); setIndex(0);
  }
  const characters = (together ? plan.cast.map(c=>c.appearance) : [appearance]).map(text=>labels.current.get(text)).filter(Boolean);
  return { characters, rememberName, projectEpoch, together, changeMethod, plan, setPlan, snapshot, loadProject, auto,setAuto, newProject,
    canUndo:!!undo.length, undo:()=>loadProject(undo[undo.length-1],true),clearUndo:()=>setUndo([]),
    resume, description, archive, art, setArt, custom, setCustom, appearance, setAppearance, outfit, setOutfit, mode, setMode, scene, setScene, model, setModel, negative, setNegative, run, start,
    canWeight, weights, setEmphasis, dialog, ask, asking, versions, index, current, reset, choose, restore, canRestore, remember,
    stale, applied, setApplied, ready: mode === 'original' || (applied && !stale && !(dialog.open && (dialog.candidate || dialog.message.trim()))) };
}

function EditDraft({draft, disabled, save}: {draft: Draft; disabled: boolean; save: (value: Draft) => void}) {
  const box = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState<Draft>({positive: ""});
  const changed = draft.positive !== value.positive || draft.negative !== value.negative;
  function cancel() {
    if (!changed || window.confirm('Закрыть без сохранения правок?')) box.current?.close();
  }
  return <>
    <button type="button" className="text-button" disabled={disabled}
      onClick={() => {setValue(draft); box.current?.showModal();}}>Изменить промт</button>
    <dialog ref={box} className="surface prompt-library" aria-label="Правка промта"
      onCancel={e => {e.preventDefault(); cancel();}}>
      <div className="lab-options">
        <h2>Правка промта</h2>
        <label>Текст промта<textarea rows={6} value={value.positive} maxLength={4096}
          onChange={e => setValue({...value, positive:e.target.value})}/></label>
        {value.negative !== undefined && <label>Исключить из изображения<textarea rows={3} value={value.negative}
          maxLength={4096} onChange={e => setValue({...value, negative:e.target.value})}/></label>}
        <small className="muted">Исходный вариант останется в истории этой сессии. Для постоянного хранения используйте «Сохранить промт» после переноса.</small>
        <div className="reference-actions">
          <button type="button" className="button primary small" disabled={!value.positive.trim() || !changed}
            onClick={() => {box.current?.close(); save(value);}}>Добавить вариант</button>
          <button type="button" className="text-button" onClick={cancel}>Отмена</button>
        </div>
      </div>
    </dialog>
  </>;
}

export function PromptHelper({ helper: h, disabled, selected, canNegate, apply, save, simple }: {
  simple?: boolean; helper: ReturnType<typeof usePrompt>; disabled: boolean; selected?: string | null; canNegate: boolean;
  save: (text: PromptText) => void; apply: (draft: Draft) => void;
}) {
  const { run } = h;
  const draft = h.current?.draft;
  const validPlan=!h.together || h.plan.cast.every(c=>c.appearance.trim());
  const configured = validPlan && !!h.model && (h.art !== 'custom' || !!h.custom.trim());
  const available = configured && !!h.scene.trim();
  const pending = h.dialog.open && (!!h.dialog.candidate || !!h.dialog.message.trim());
  const format=<>
      {!simple && <>
      <label>Режим обработки<select value={h.mode} disabled={disabled} onChange={e => h.setMode(e.target.value)}>
        {Object.entries(modes).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
      </select></label>
      <small className="muted">Степень творческой свободы задаёт режим обработки. Выбранный стиль имеет приоритет над стилем в тексте.</small>
      </>}
      <label>Художественный стиль<select value={h.art} disabled={disabled} onChange={e => h.setArt(e.target.value)}>
        {Object.entries(styles).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </select></label>
      {h.art === 'custom' && <label>Свой стиль<input maxLength={180} value={h.custom} disabled={disabled}
        placeholder="Например, акварель на фактурной бумаге" onChange={e => h.setCustom(e.target.value)}/></label>}
  </>;
  return <>
    <label className="check"><input type="checkbox" checked={h.mode !== 'original'} disabled={disabled}
      onChange={e => h.setMode(e.target.checked ? 'adapt' : 'original')}/>Помощник промтов</label>
    {h.mode !== 'original' && <div className="lab-helper">
      <div className="segmented prompt-method" role="group" aria-label="Способ подготовки промта">
        <button type="button" disabled={disabled} aria-pressed={!h.dialog.open} onClick={() => h.changeMethod(false)}>
          <Sparkles size={15}/>Быстро</button>
        <button type="button" disabled={disabled} aria-pressed={h.dialog.open&&!h.together} onClick={() => h.changeMethod(true)}>
          <MessageCircle size={15}/>Обсудить сцену</button>
        <button type="button" disabled={disabled} aria-pressed={h.together} onClick={()=>h.changeMethod(true,true)}>
          <WandSparkles size={15}/>Создать вместе</button>
      </div>
      {h.together && <>
        <small className="muted">Начните с одной фразы. Обсудите варианты и примите понравившееся описание. Можно сразу подготовить промт без карточки.</small>
        <SceneProjects key={h.projectEpoch} snapshot={h.snapshot} disabled={disabled} load={h.loadProject}
          canSave={!!h.scene.trim()&&validPlan&&!h.dialog.stale&&(!h.dialog.candidate||!!h.dialog.candidate.scene.trim())}/>
        <div className="reference-actions">
          <button type="button" className="text-button" disabled={disabled} onClick={h.newProject}>Новая сцена</button>
          <button type="button" className="text-button" disabled={disabled||!h.canUndo} onClick={h.undo}>Вернуться на шаг</button>
        </div>
      </>}
      {h.together && !simple ? <details className="scene-projects" open={h.art==='custom'&&!h.custom.trim()?true:undefined}>
        <summary>Подготовка промта · {styles[h.art]}</summary>
        <div className="scene-plan">{format}</div>
      </details> : format}
      {!h.together && <><AppearanceLibrary label={simple?'Выбрать персонажа':undefined} disabled={disabled} current={h.appearance} apply={(text,name,outfit)=>{h.rememberName(text,name);h.setAppearance(text);h.setOutfit(outfit);}}/>
      {(!simple || h.appearance) && <label>Внешность персонажа · необязательно<textarea rows={2} maxLength={800}
        value={h.appearance} disabled={disabled} placeholder="Постоянные черты для следующих сцен в этой сессии"
        onChange={e => h.setAppearance(e.target.value)}/></label>}
      {(!simple || h.outfit) && <label>Одежда персонажа · необязательно<textarea rows={2} maxLength={400}
        value={h.outfit} disabled={disabled} placeholder="Оставьте пустым, чтобы взять одежду из сцены"
        onChange={e=>h.setOutfit(e.target.value)}/></label>}</>}
      <label>Описание на русском языке<textarea rows={3} maxLength={4096} value={h.scene} disabled={disabled}
        placeholder={h.together?'Например, хочу картину про пару на прогулке в Париже':'Например, домик среди заснеженных сосен на рассвете'} onChange={e => h.setScene(e.target.value)}/></label>
      <div className="reference-actions">
        <button type="button" className="text-button" disabled={disabled || !h.scene.trim()}
          onClick={()=>save({...h.description,positive:'',negative:''})}>Сохранить описание</button>
        <small className="muted">{h.archive.enabled ? 'История включена · описания и промты сохраняются локально' :
          h.archive.enabled===false ? 'История отключена' : 'Проверяем историю…'} · Мои промты → История описаний</small>
      </div>
      {h.archive.error && <small role="alert">История недоступна. {h.archive.error}</small>}
      {simple && !h.model && <small className="muted">Обновите список Ollama и выберите помощника. Для готового промта отключите помощника.</small>}
      {simple && h.mode !== 'adapt' && <small>Режим обработки · {modes[h.mode]}</small>}
      <ModelSelect maxModelMiB={run.result?.max_model_mib} value={h.model} set={name => { run.clear(); h.setModel(name); }} disabled={disabled} selected={selected}/>
      {h.together && <ScenePlan remember={h.rememberName} plan={h.plan} set={h.setPlan} disabled={disabled||!!h.dialog.candidate}/>}
      {h.together && h.dialog.candidate && <small className="muted">Примите или отклоните предложение, чтобы изменить персонажей и карточку.</small>}
      {(!simple || h.auto) && <label className="check"><input type="checkbox" checked={h.auto} disabled={disabled}
        onChange={e=>h.setAuto(e.target.checked)}/>При обрыве по лимиту запросить более короткий вариант · до двух повторов</label>}
      {run.result?.status==='completed' && <ModelMemory metrics={run.result.metrics} timing/>}
      {!!run.result?.metrics?.continuations && <small role="status">Повторов из-за лимита · {run.result.metrics.continuations}</small>}
      {h.dialog.open && <SceneDiscussion clearUndo={h.clearUndo} dialog={h.dialog} disabled={disabled} available={available || (configured && h.together && !!h.dialog.message.trim())} ask={h.ask}/>}
      {h.canWeight && (!simple || h.weights) && <div>
        <label className="check"><input type="checkbox" checked={h.weights} disabled={disabled}
          onChange={e => h.setEmphasis(e.target.checked)}/>Усилить важные детали</label>
        <small className="muted">Теги SDXL · отметьте приоритет словом «обязательно». До трёх акцентов, например (blue dress:1.25).</small>
      </div>}
      {canNegate && (!simple || h.negative) && <label className="check"><input type="checkbox" checked={h.negative} disabled={disabled}
        onChange={e => h.setNegative(e.target.checked)}/>Подготовить негативный промт</label>}
      {run.active && <small role="status">{run.result?.phase === 'comfy_stop' ? 'Останавливаем ComfyUI…'
        : run.result?.phase === 'waiting_vram' ? memoryWait(run.result)
        : run.result?.phase === 'loading' ? 'Загружаем модель Ollama…' : h.asking ? 'Обсуждаем сцену…' : 'Готовим промт…'}</small>}
      {run.active ? <button type="button" className="button subtle" disabled={run.cancelling} onClick={() => void run.cancel()}>{run.cancelling ? 'Останавливаем…' : 'Остановить подготовку'}</button>
        : <button type="button" className="button subtle" disabled={disabled || !available || pending}
          onClick={() => h.start(canNegate)}><Sparkles size={16}/>{draft ? 'Подготовить заново' : 'Подготовить промт'}</button>}
      {run.error && <div role="alert" className="lab-alert">
        {run.result?.reason==='preflight'&&<p>{run.result.comfy_stopped?'ComfyUI остановлен. ':''}Помощник не загружен · {h.model}</p>}
        {run.error}
        {run.result?.max_model_mib!=null&&<p>Для этой модели можно разрешить частичную загрузку в RAM. В разделе «Тестирование ИИ» откройте «Обзор» → «Память Ollama» → «GPU и RAM».</p>}
        {run.result?.reason==='preflight'&&h.asking&&h.dialog.open&&!!h.dialog.message.trim()&&<p>Уточнение сохранено в поле выше. После освобождения памяти нажмите «Отправить» или Ctrl + Enter.</p>}
      </div>}
      {run.result?.status === 'cancelled' && <small>Подготовка остановлена. Описание сохранено.</small>}
      {!h.dialog.open && (h.dialog.candidate || !!h.dialog.message.trim()) && <small className="muted">
        В быстром режиме используется только основное описание. В обсуждении есть непринятые изменения.</small>}
      {h.dialog.open && !!h.dialog.message.trim() && !run.busy && !run.error && <small className="muted">Отправьте уточнение или очистите его перед подготовкой промта.</small>}
      {h.versions.length > 1 && <label>Вариант промта<select disabled={disabled || pending} value={h.index}
        onChange={e => h.choose(Number(e.target.value))}>
        {h.versions.map((v, i) => <option key={v.number} value={i}>№ {v.number} · {v.draft.positive.slice(0, 52)}</option>)}
      </select></label>}
      {draft && h.stale && <div className="lab-draft">
        <b>Текст прошлого варианта</b>
        <p>{draft.positive}</p>
        {draft.negative && <p>{draft.negative}</p>}
        {h.canRestore && <button className="button subtle small" type="button"
          disabled={disabled} onClick={h.restore}>Вернуть вариант</button>}
      </div>}
      {draft && h.stale && <small className="lab-alert">Параметры изменились. Верните прежние настройки или подготовьте новый промт.
        {h.applied && <button className="text-button" type="button" disabled={disabled}
          onClick={() => h.setMode('original')}>Оставить перенесённый текст без перезапуска помощника</button>}</small>}
      {draft && !h.stale && !h.applied && <div className="lab-draft">
        <b>Предпросмотр</b>
        <small className="muted">Выбранный стиль · {h.art === 'custom' ? h.custom.trim() : styles[h.art]}</small>
        <p>{draft.positive}</p>
        {draft.negative && <><b>Исключить</b><p>{draft.negative}</p></>}
        <div className="reference-actions">
          <button type="button" className="button subtle small" disabled={disabled || pending}
            onClick={() => apply(draft)}>Перенести в поля промта</button>
          <EditDraft key={h.current.number} disabled={disabled || pending} draft={draft} save={h.remember}/>
        </div>
      </div>}
      {h.applied && !h.stale && <small role="status">Проверьте текст ниже. Вы можете изменить его перед генерацией.</small>}
      {(h.versions.length > 0 || h.dialog.history.length > 0) && <div className="reference-actions">
        <small className="muted">В этой сессии храним до 10 вариантов промта и 20 пар реплик.</small>
        <button type="button" disabled={disabled} className="text-button" onClick={h.reset}>Очистить историю</button>
      </div>}
    </div>}
  </>;
}

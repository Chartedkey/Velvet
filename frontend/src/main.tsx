import { ImageWorkspace, PhotoChatContext } from './photoChat';
import { useEffect, useRef, useState } from 'react';
import { ChatHistory, type Direction } from './chatHistory';
import { ChatSetup } from './chatSetup';
import { SceneDialog, type SceneAction } from './chatScenes';
import { readPhoto } from './faceDetail';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight, ArrowUp, Camera, ChevronDown, Coffee, Copy, FlaskConical, Images, Menu, MessageCircle,
  Moon, PanelRight, Pin, RefreshCw, Settings2, ShieldCheck, Sparkles, Square, UserRound, X,
} from 'lucide-react';
import { API, dateLabel, emptyImage, portrait, readDraft, request } from './api';
import type { ImageParams, Job, Message, Settings, State } from './api';
import { CharacterEditor } from './character';
import { activeJob, EmptyCharacter, Gallery, MemoryView, Modal, SettingsView, Studio } from './views';
import { LabView, MonitorPanel, StudioView, useLab } from './lab';
import './style.css';
import { LocalGallery, type Restore } from './gallery';
import './lab.css';

// Do not transmit error text, stack traces, component props or URLs.
function reportFailure(kind: 'exception' | 'rejection') {
  void fetch(API + '/desktop/frontend/' + kind, { method: 'POST' }).catch(() => {});
}
window.addEventListener('error', () => reportFailure('exception'));
window.addEventListener('unhandledrejection', () => reportFailure('rejection'));

const navigation = [
  ['chat', 'Чат', MessageCircle], ['profile', 'Профиль', UserRound], ['studio', 'Студия', Sparkles],
  ['gallery', 'Галерея', Images], ['memory', 'Память', Pin], ['lab', 'Тестирование ИИ', FlaskConical], ['settings', 'Настройки', Settings2],
] as const;
type Page = typeof navigation[number][0] | 'welcome' | 'wizard';

function Welcome({ openDemo, openWizard, busy }: { openDemo: () => void; openWizard: () => void; busy: boolean }) {
  return <main className="welcome">
    <img className="welcome-portrait" src="/portrait.webp" alt="Алиса, вымышленный демо-персонаж" />
    <div className="welcome-content">
      <div className="pill"><span /> ИНТЕРАКТИВНОЕ ДЕМО</div>
      <h1>Ваш личный<br /><em>мир общения.</em></h1>
      <p>Познакомьтесь с Алисой или создайте своего персонажа. Общайтесь, сохраняйте важные моменты и собирайте иллюстрации в галерее.</p>
      <div className="actions">
        <button className="button primary" disabled={busy} onClick={openDemo}>Открыть демо <ArrowRight size={17} /></button>
        <button className="button subtle" disabled={busy} onClick={openWizard}>Создать персонажа</button>
      </div>
      <span className="welcome-privacy"><ShieldCheck size={16} /> Локально · без аккаунта и GPU</span>
    </div>
    <aside className="welcome-credit"><span>ДЕМО-ПЕРСОНАЖ</span><strong>Алиса, 29</strong></aside>
  </main>;
}

function App() {
  const [state, setState] = useState<State | null>(null);
  const imagesOnly = !!state?.image_workspace;
  const [page, setPage] = useState<Page>('welcome');
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState(false);
  const [mobilePanel, setMobilePanel] = useState(false);
  const [imageSettings, setImageSettings] = useState(0);
  const [restore, setRestore] = useState<Restore>();
  const [demoReplay, setDemoReplay] = useState(false);
  const [imageDialog, setImageDialog] = useState(false);
  const [image, setImage] = useState<ImageParams>(emptyImage);
  const [draft, setDraft] = useState(() => readDraft('velvet-chat-draft', ''));
  const draftOwner = useRef<string | undefined>(undefined);
  const streams = useRef(new Map<string, EventSource>());
  const refreshNumber = useRef(0);
  const [paging, setPaging] = useState(false);
  const [sceneAction,setSceneAction] = useState<SceneAction>();
  const [sceneError,setSceneError] = useState('');
  const [pictureMode,setPictureMode] = useState<''|'ask'|'new'>('');
  const [discuss,setDiscuss] = useState('');
  const [configurePhoto,setConfigurePhoto] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [chatSetup,setChatSetup] = useState(false);
  const [attachment,setAttachment] = useState('');
  const [consent,setConsent] = useState(false);
  const [reading,setReading] = useState(false);
  const [preview,setPreview] = useState('');
  const photoInput = useRef<HTMLInputElement>(null);
  const sendId = useRef<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  async function refresh() {
    const number = ++refreshNumber.current;
    const updated = await request<State>('/state');
    if (number === refreshNumber.current) setState(updated);
    return updated;
  }

  async function changePage(direction: Direction) {
    if (!activePersona || !messages?.length || paging) return;
    const number = refreshNumber.current;
    const params = new URLSearchParams({persona: activePersona});
    if (direction === 'before') params.set('before', messages[0].id);
    if (direction === 'after') params.set('after', messages[messages.length - 1].id);
    setPaging(true);
    try {
      const result = await request<Pick<State, 'messages' | 'older' | 'newer'>>('/messages?' + params);
      if (number === refreshNumber.current && result.messages.length) {
        setState(old => old && old.character?.persona_id === activePersona ? { ...old, ...result } : old);
      }
    } catch (e) { showError(e); }
    finally { setPaging(false); }
  }

  function showError(reason: unknown) {
    setError(reason instanceof Error ? reason.message : 'Операция не выполнена.');
  }

  function watch(job: Job, completed?:()=>void) {
    if (streams.current.has(job.id)) return;
    if (!activeJob(job)) { if(job.status==='completed') completed?.(); void refresh().catch(showError); return; }
    setJobs(previous => ({ ...previous, [job.id]: job }));
    const events = new EventSource(API + '/jobs/' + job.id + '/events');
    streams.current.set(job.id, events);
    const stop = () => { events.close(); streams.current.delete(job.id); };
    events.onmessage = event => {
      const current = JSON.parse(event.data) as Job;
      setJobs(previous => {
        const next = { ...previous };
        if (activeJob(current)) next[current.id] = current;
        else delete next[current.id];
        return next;
      });
      if (!activeJob(current)) {
        stop();
        if (current.status==='completed') completed?.();
        if (current.error) setError(current.error.message);
        else if (current.status === 'cancelled') setNotice('Задача отменена.');
        else if (current.kind === 'image') setNotice('Демо-иллюстрация сохранена в галерее.');
        void refresh().catch(showError);
      }
    };
    events.onerror = () => {
      stop();
      setError('Поток прерван. Можно переподключиться или проверить статус задачи.');
      setJobs(previous => { const next = { ...previous }; delete next[job.id]; return next; });
    };
  }

  async function connect() {
    setError('');
    await request('/session', 'POST');
    const data = await refresh();
    data.jobs.forEach(job=>watch(job));
    setPage(current => current === 'welcome' ? (data.image_workspace ? 'studio' : data.character ? 'chat' : current) : current);
  }

  useEffect(() => {
    void connect().catch(showError);
    const active = streams.current;
    return () => { active.forEach(events => events.close()); active.clear(); };
  }, []);

  const running = Object.values(jobs).filter(activeJob);
  const chatJob = running.find(job => job.kind === 'chat');
  const messages = state?.messages;
  const activePersona = imagesOnly ? undefined : state?.character?.persona_id;
  useEffect(() => {
    if (draftOwner.current === activePersona) return;
    const legacy = draftOwner.current === undefined ? readDraft('velvet-chat-draft', '') : '';
    draftOwner.current = activePersona;
    sendId.current = null;
    setDraft(activePersona ? readDraft('velvet-chat-draft-' + activePersona, legacy) : '');
    if (activePersona) localStorage.removeItem('velvet-chat-draft');
    setImage(emptyImage);
    setSceneAction(undefined); setSceneError('');
    setChatSetup(false); setPictureMode(''); setDiscuss(''); setConfigurePhoto(false); setAttachment(''); setConsent(false); setPreview('');
  }, [activePersona]);
  const streamText = chatJob?.text;
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [messages, streamText, page, attachment]);
  useEffect(()=>{
    const log=bottom.current?.parentElement;
    if (!log) return;
    const observer=new ResizeObserver(()=>bottom.current?.scrollIntoView({block:'end'}));
    observer.observe(log);
    return ()=>observer.disconnect();
  },[activePersona,page]);

  function go(destination: Page) { setPictureMode(''); setDiscuss(''); setPage(destination); setMenu(false); setDemoReplay(false); }
  function changeDraft(next: string) {
    if (next !== draft) {
      sendId.current = null;
      if(pictureMode==='ask') setPictureMode('');
    }
    setDraft(next);
    localStorage.setItem('velvet-chat-draft' + (activePersona ? '-' + activePersona : ''), JSON.stringify(next));
  }

  async function mutate(path: string, method: string, body?: unknown) {
    setError('');
    setNotice('');
    try { await request(path, method, body); await refresh(); return true; }
    catch (issue) { showError(issue); return false; }
  }

  async function openDemo() {
    setBusy(true);
    try { if (await mutate('/demo', 'POST')) go('chat'); }
    finally { setBusy(false); }
  }

  async function enqueue(path: string, params?: unknown) {
    setError('');
    setNotice('');
    const job = await request<Job>(path, 'POST', params);
    watch(job);
    return job;
  }

  const local = imagesOnly ? null : state?.chat;
  function clearPhoto() {
    setAttachment(''); setConsent(false); sendId.current = null;
  }

  async function attach(file:File|string) {
    if (reading || sending || !local) return;
    setReading(true); setError('');
    try {
      const photo = await readPhoto(file,16000000);
      if (draftOwner.current !== activePersona) return;
      clearPhoto(); setAttachment(photo.url); go('chat');
    } catch { setError('Выберите доступный PNG, JPEG или WebP до 8 МиБ и 16 Мп.'); }
    finally { setReading(false); }
  }

  const canSend = !sending && !reading && (attachment ? !!local && consent : !!draft.trim());
  const pictureBusy = !!local && (sending || reading || !!chatJob || !!attachment);
  async function submitScene(action:SceneAction, notes:string) {
    if(pictureBusy || !local) return;
    setSending(true); setSceneError(''); setError(''); setNotice('');
    try {
      const result = await request<Job|{intent:'configure'}>('/messages','POST',{
        request_id:action.requestId, persona_id:activePersona, model:local.model, content:notes,
        ...(action.compare ? {compare_face:action.message.id} : {scene_from:action.message.id}),
      });
      if(draftOwner.current!==activePersona) return;
      if('intent' in result) {
        setSceneAction(action); setConfigurePhoto(true); setChatSetup(true);
        return;
      }
      setSceneAction(undefined); setPictureMode(''); setDiscuss('');
      watch(result);
      await refresh().catch(showError);
    } catch (issue) {
      if(sceneAction) setSceneError((issue as Error).message);
      else showError(issue);
    } finally {setSending(false);}
  }
  function chooseScene(message:Message, mode:'direct'|'edit'|'compare') {
    const action = {message,compare:mode==='compare',requestId:crypto.randomUUID()};
    setSceneError('');
    if(mode==='direct' && local?.pictures) {void submitScene(action,''); return;}
    setSceneAction(action);
    if(!local?.pictures && mode!=='compare') {setConfigurePhoto(true); setChatSetup(true);}
  }
  function requestPicture(example?:string) {
    if(pictureBusy) return;
    if(example && !draft) changeDraft(example);
    sendId.current=null;
    setDiscuss(''); setPictureMode('new');
    if (!local?.pictures) { setConfigurePhoto(true); setChatSetup(true); }
    else composer.current?.focus();
  }
  async function send(content: string, choice?:'text'|'new') {
    if (!canSend || chatJob || (pictureMode==='ask' && !choice)) return;
    setSending(true);
    const id = sendId.current ?? crypto.randomUUID();
    sendId.current = id;
    try {
      setError(''); setNotice('');
      const result = await request<Job|{intent:'ask'|'describe'|'configure'}>('/messages','POST',{
        content, request_id:id, persona_id:activePersona, model:local?.model,
        ...(attachment ? {photo:attachment.split(',')[1], consent} : discuss ? {discuss}
          : {picture:choice || (pictureMode==='new'?'new':undefined)}) });
      if ('intent' in result) {
        sendId.current=null;
        if(result.intent==='describe') { changeDraft(''); setPictureMode('new'); }
        if(result.intent==='ask') setPictureMode('ask');
        if(result.intent==='configure') {
          if(choice==='new') setPictureMode('new');
          setConfigurePhoto(true); setChatSetup(true);
        }
        return;
      }
      watch(result);
      setPictureMode(''); setDiscuss(''); clearPhoto(); changeDraft('');
      sendId.current = null;
      await refresh();
    } catch (issue) { showError(issue); }
    finally { setSending(false); }
  }

  function imagePrompt(prompt = '') {
    if(local) { requestPicture(prompt); return; }
    setImage({ ...emptyImage, prompt, in_chat: true });
    setImageDialog(true);
  }

  function cancel(id: string) {
    void mutate('/jobs/' + id + '/cancel', 'POST');
  }

  function updateSettings(settings: Settings) {
    void mutate('/settings', 'PUT', { profile: settings.profile, hardware: settings.hardware, panel: settings.panel });
  }

  const lab = useLab(!!state, page === 'lab' || page === 'studio');
  const studio = page === 'studio' && !demoReplay && (imagesOnly || lab.snapshot?.enabled !== false);
  const character = imagesOnly ? null : state?.character;
  const [narrow,setNarrow] = useState(()=>window.matchMedia('(max-width: 480px)').matches);
  useEffect(()=>{
    const query = window.matchMedia('(max-width: 480px)');
    const sync = () => { setNarrow(query.matches); setMobilePanel(false); };
    query.addEventListener('change',sync);
    return ()=>query.removeEventListener('change',sync);
  },[]);
  const panelOpen = narrow ? mobilePanel : !!state?.settings.panel;
  function togglePanel() {
    if (narrow) setMobilePanel(!mobilePanel);
    else if (state) updateSettings({ ...state.settings, panel: !state.settings.panel });
  }
  const linked = new Set(state?.media.filter(item => item.parameters?.in_chat).map(item => item.id));
  const onWizardBack = () => go(character ? 'profile' : 'welcome');
  const file = (id: string) => state?.media.find(media => media.id === id);
  const latest = state?.newer ? undefined : state?.messages.at(-1);
  const deletedPhotos = new Set(state?.messages.filter(m=>m.photo_deleted).map(m=>m.id));
  const time = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const demoGallery = state && <Gallery media={state.media} linked={linked} mutate={(path, method) => void mutate(path, method)}
        replay={params => { setImage({ ...params, simulate_oom: false, in_chat: false }); go('studio'); setDemoReplay(true); }} />;
  const imageForm = character && <Studio character={character} value={image} setValue={setImage}
    jobs={running} cancel={cancel} inChat={imageDialog} generate={() => {
      void enqueue('/images/jobs', { ...image, in_chat: imageDialog }).then(() => {
        if (imageDialog) setImageDialog(false);
      }).catch(showError);
    }} />;

  const sections = imagesOnly || !state ? navigation.filter(([id])=>['studio','gallery','lab'].includes(id)) : navigation;
  return <ImageWorkspace.Provider value={imagesOnly}><PhotoChatContext.Provider value={local&&activePersona&&character ? {
    persona:activePersona, name:character.name, model:local.model, vision:local.vision,
    messages:messages||[], busy:sending, job:chatJob, error, cancel, open:()=>go('chat'),
    async send(body,done) {
      setSending(true);setError('');setNotice('');
      try {
        const job=await request<Job>('/messages','POST',{...body,persona_id:activePersona,model:local.model});
        watch(job,done);
        await refresh().catch(showError);
      } catch (issue) {showError(issue);throw issue;}
      finally { setSending(false); }
    },
  }:null}>
  <div className="shell">
    <aside className={'sidebar' + (menu ? ' open' : '')}>
      <button className="brand" onClick={() => go(imagesOnly ? 'studio' : character ? 'chat' : 'welcome')} aria-label="Velvet, главная">
        <span className="brand-icon"><Sparkles size={20} strokeWidth={1.7} /></span><span>Velvet<i>.</i></span>
      </button>
      <nav aria-label="Основная навигация">{sections.map(([key, label, Icon]) =>
        <button key={key} className={page === key ? 'nav-active' : ''} aria-current={page === key ? 'page' : undefined}
          onClick={() => go(key)}><Icon size={19} strokeWidth={1.7} />{label}</button>)}</nav>
      <div className="sidebar-bottom">
        <MonitorPanel lab={lab} open={() => go('lab')} />
        <div className="local-state"><span className="status-dot" /><div><strong>Локальный режим</strong><small>{imagesOnly || lab.snapshot?.enabled ? 'Студия · ComfyUI' : 'Чат и студия · демо'}</small></div></div>
        {imagesOnly && <button className="sidebar-profile" aria-current={page==='settings'?'page':undefined}
          onClick={()=>go('settings')}><span className="avatar"><Settings2 size={17}/></span>
          <span><strong>Настройки</strong><small>Движки и обновления</small></span></button>}
        {!imagesOnly && state && <button className="sidebar-profile" onClick={() => go(character ? 'profile' : 'settings')}>
          <span className="avatar">{character ? <img src={portrait(character)} alt="" /> : <UserRound size={17} />}</span>
          <span><strong>{character?.name ?? 'Velvet'}</strong><small>{character ? 'Ваш персонаж' : 'Настройки приложения'}</small></span><ChevronDown size={14} />
        </button>}
      </div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <button className="icon-btn mobile-menu" aria-label="Меню" onClick={() => setMenu(!menu)}>{menu ? <X size={21} /> : <Menu size={21} />}</button>
        <div className="breadcrumb"><span>Velvet</span><span>/</span><strong>{navigation.find(([key]) => key === page)?.[1] ?? (page === 'wizard' ? 'Новый персонаж' : 'Первый запуск')}</strong></div>
        <span className="pill top-pill"><Sparkles size={13} /> {page==='memory' ? 'Локальная память' : page==='chat' && local ? 'Локальный чат' : page === 'gallery' && lab.snapshot?.enabled ? 'Локальная галерея' : studio ? 'Локальная студия' : page === 'lab' && lab.snapshot?.enabled ? 'Локальный тест' : imagesOnly ? 'Локальный режим' : 'Демо-режим'}</span>
        {page === 'chat' && character && <button className="icon-btn top-panel" aria-label="Панель персонажа" aria-pressed={panelOpen}
          onClick={togglePanel}><PanelRight size={19} /></button>}
      </header>
      {(error || notice) && <div className={'feedback ' + (error ? 'error' : '')} role={error ? 'alert' : 'status'}>
        <span>{error || notice}</span>
        {error && <button className="text-button" onClick={() => void connect().catch(showError)}>Переподключиться</button>}
        <button className="icon-btn" aria-label="Закрыть уведомление" onClick={() => { setError(''); setNotice(''); }}><X size={17} /></button>
      </div>}
      {!state && <div className="empty"><Sparkles size={24} /><p>{error ? 'Сервер Velvet недоступен' : 'Подключение к Velvet…'}</p></div>}
      {state && <LabView imageSettings={imageSettings} visible={page === 'lab'} lab={lab} settings={() => go('settings')} />}
      {state && <StudioView restore={restore} dismiss={()=>setRestore(undefined)} lab={lab} visible={studio} configure={() => {
        setImageSettings(n => n + 1); go('lab');
      }} />}
      {state && !imagesOnly && page === 'welcome' && <Welcome openDemo={() => void openDemo()} openWizard={() => go('wizard')} busy={busy} />}
      {state && (page === 'wizard' || (page === 'profile' && character)) && <CharacterEditor
        vision={{enabled: !!lab.snapshot?.enabled, selected: lab.snapshot?.enabled ? lab.snapshot.preferences.selection : null, refresh: lab.refresh}}
        key={page + (state.character?.persona_id ?? "")} state={state} wizard={page === 'wizard'}
        onBack={onWizardBack} refresh={refresh} onReplace={() => go('wizard')} onSave={async form => {
          const { name, age, description, system_prompt, style, appearance, biography, interests, personality, speech, relationship, greeting, traits, references, confirmed } = form;
          await request('/character' + (page === 'wizard' && character ? '?replace=true' : ''), 'PUT',
            { name, age, description, system_prompt, style, appearance, biography, interests, personality, speech, relationship, greeting, traits, references, confirmed });
          await refresh();
          go('chat');
        }} />}
      {state && page === 'gallery' && (lab.snapshot?.enabled ?
        <LocalGallery active={character??null} attach={local && !reading && !sending && !attachment ? file=>void attach(file) : undefined} refresh={refresh} demo={imagesOnly?null:demoGallery} openStudio={()=>go('studio')} restore={value=>{setRestore(value);go('studio');}}/> :
        lab.snapshot && !imagesOnly ? demoGallery : <p>{lab.issue || 'Открываем Галерею…'}</p>)}
      {state && page === 'settings' && <SettingsView state={state} save={updateSettings} reset={() => {
        void mutate('/state', 'DELETE').then(ok => {
          if (!ok) return;
          streams.current.forEach(events => events.close());
          streams.current.clear();
          setJobs({});
          changeDraft('');
          for (const key of Object.keys(localStorage)) {
            if (key.startsWith('velvet-chat-draft')) localStorage.removeItem(key);
          }
          localStorage.removeItem('velvet-character-draft');
          localStorage.removeItem('velvet-character-mode');
          go(imagesOnly?'studio':'welcome');
        });
      }} />}
      {state && !imagesOnly && !character && !studio && ['chat', 'profile', 'studio', 'memory'].includes(page) && <EmptyCharacter onStart={() => go('welcome')} />}
      {state && character && page === 'memory' && <MemoryView key={activePersona} state={state} mutate={mutate} />}
      {state && character && page === 'studio' && !studio && !imageDialog && imageForm}
      {state && character && page === 'chat' && <div className={'chat-layout' + (panelOpen ? '' : ' collapsed')}>
        <main className="chat">
          <div className="chat-head">
            <img className="avatar" src={portrait(character)} alt="" />
            <div className="chat-name"><h1>{character.name}</h1><p title={local?.model}><span className="status-dot" /> {local ? 'Ollama · '+local.model : 'Демо-персонаж'}</p></div>
            {(lab.snapshot?.enabled || local) && <button className="button subtle small chat-config" aria-label="Модели чата"
              disabled={sending || !!chatJob || reading} onClick={()=>setChatSetup(true)}><Settings2 size={16}/><span>Модели чата</span></button>}
            <button className="icon-btn" aria-label="Открыть профиль" onClick={() => go('profile')}><UserRound size={19} /></button>
          </div>
          <ChatHistory key={activePersona} state={state} busy={paging || !!chatJob || sending}
            change={direction => void changePage(direction)} memory={() => go('memory')}/>
          <div className="conversation" role="log" aria-label="Сообщения">
            {state.messages.length > 0 && <div className="day"><span />{dateLabel(state.messages[0].created_at)}<span /></div>}
            {state.messages.map(message => <article key={message.id} className={'message ' + message.role}>
              {message.role === 'assistant' && <img className="avatar" src={portrait(character)} alt="" />}
              <div className="message-body">
                <div className="message-meta"><strong>{message.role === 'assistant' ? character.name : 'Вы'}</strong><time>{time(message.created_at)}</time></div>
                <div className="bubble">
                  {message.scene_excerpt && <blockquote className="scene-quote">{message.scene_excerpt}</blockquote>}
                  {message.content}
                  {message.photo_id && <button className="message-image" onClick={()=>setPreview(message.id)}>
                    <img loading="lazy" onLoad={e=>{
                      const log = bottom.current?.parentElement;
                      if(log && log.scrollHeight-log.scrollTop-log.clientHeight <= e.currentTarget.height+24)
                        bottom.current?.scrollIntoView({block:'end'});
                    }} src={API+'/messages/'+message.id+'/photo'} alt="Фото в чате"/></button>}
                  {message.generated && message.photo_id && <>
                    {message.first_pass && <p className="muted fine">Сцена без второго прохода. Автопоиск лица не дал результата.</p>}
                    {local && <button className="button subtle small" disabled={pictureBusy}
                      onClick={()=>{setPictureMode(''); setDiscuss(message.id); sendId.current=null; composer.current?.focus();}}>Обсудить фото</button>}
                  </>}
                  {local && message.comparison && <button className="button subtle small" disabled={pictureBusy}
                    onClick={()=>chooseScene(message,'compare')}>Сравнить лицо</button>}
                  {message.photo_deleted && <p className="muted fine">Фото удалено</p>}
                  {message.review_failed && <p className="muted fine">Черновик памяти не подготовлен. Ответ сохранён.</p>}
                  {message.limited && <p className="muted fine">Достигнут лимит ответа</p>}
                  {message.media_id && (file(message.media_id) ? <button className="message-image" onClick={() => go('gallery')}>
                    <img src={file(message.media_id)?.url} alt={file(message.media_id)?.parameters.prompt} /></button>
                    : <p className="muted fine">Иллюстрация удалена из галереи.</p>)}
                </div>
                <div className="message-tools">
                  {local && message.role==='assistant' && !!message.content.trim() && !message.generated && !message.media_id && <>
                    <button className="text-button scene-action" disabled={pictureBusy || paging}
                      onClick={()=>chooseScene(message,'direct')}><Camera size={14}/>Увидеть эту сцену</button>
                    <button className="text-button scene-action" disabled={pictureBusy || paging}
                      onClick={()=>chooseScene(message,'edit')}>Уточнить сцену</button>
                  </>}
                  {message.content && <button className="icon-btn" title="Копировать" aria-label="Копировать сообщение"
                    onClick={() => void navigator.clipboard.writeText(message.content).then(() => setNotice('Сообщение скопировано.')).catch(showError)}><Copy size={14} /></button>}
                  {!message.photo_deleted && (local ? latest?.id===message.id && (message.source || message.role==='user')
                    : message.provider!=='ollama' && (message.source || (message.role==='user' && latest?.id===message.id))) &&
                    !(message.source && deletedPhotos.has(message.source)) && <button className="icon-btn" title="Повторить ответ"
                    aria-label="Повторить ответ" disabled={!!chatJob || sending} onClick={() => {
                      setSending(true);
                      void enqueue('/messages/' + message.id + '/retry').catch(showError).finally(() => setSending(false));
                    }}><RefreshCw size={14} /></button>}
                </div>
              </div>
            </article>)}
            {chatJob && <article className="message assistant"><img className="avatar" src={portrait(character)} alt="" />
              <div className="message-body"><div className="message-meta"><strong>{character.name}</strong><span>{chatJob.local ? 'Ollama' : 'Демо-ответ'}</span></div>
                <div className="bubble streaming">{chatJob.stage==='stopping' ? 'Останавливаю…' : chatJob.stage==='vision' ? 'Рассматривает фото…' :
                  chatJob.stage==='photo_prompt' ? 'Готовлю описание кадра…' :
                  chatJob.stage?.startsWith('photo_') ? (chatJob.stage==='photo_face'?'Обрабатываю лицо…':'Создаю фото…')+(chatJob.steps?' '+chatJob.steps.join(' / '):'') :
                  chatJob.text || (chatJob.status === 'queued' ? 'В очереди…' : 'Печатает…')}
                  {chatJob.stage === 'review' && <p role="status" className="muted fine">Готовлю черновики для памяти…</p>}</div></div></article>}
            <div ref={bottom} />
          </div>
          <div className="composer-wrap">
            {local && (pictureMode || discuss) ? <div className="chat-attachment picture-mode" role="status">
              {discuss && <img src={API+'/messages/'+discuss+'/photo'} alt="Обсуждаемый снимок"/>}
              <strong>{discuss?'Задайте вопрос об этом фото':pictureMode==='ask'?'Показать на фото?':'Следующее сообщение — описание фото'}</strong>
              {pictureMode==='ask' && <>
                <button className="button primary small" disabled={sending} onClick={()=>void send(draft,'new')}>Да, фото</button>
                <button className="button subtle small" disabled={sending} onClick={()=>void send(draft,'text')}>Только текст</button>
              </>}
              <button className="button subtle small" disabled={sending} onClick={()=>{setPictureMode(''); setDiscuss(''); sendId.current=null;}}>Отмена</button>
            </div> : <div className="chips suggestions">
              <button onClick={() => changeDraft('Как прошёл твой день?')}><MessageCircle size={14} /> Как прошёл день?</button>
              <button onClick={() => changeDraft('Расскажи о любимом кафе')}><Coffee size={14} /> О любимом кафе</button>
              {local ? <button disabled={pictureBusy} onClick={()=>requestPicture()}><Images size={14}/> Попросить фото</button>
                : <button onClick={() => imagePrompt('Кофе у дождливого окна')}><Sparkles size={14} /> Создать сцену</button>}
            </div>}
            {attachment && <div className="chat-attachment">
              <img src={attachment} alt="Фото перед отправкой"/>
              <label className="check"><input type="checkbox" checked={consent} disabled={sending}
                onChange={e=>setConsent(e.target.checked)}/>У меня есть право использовать фото. Сохранить копию в чате.</label>
              <button className="icon-btn" aria-label="Убрать фото" disabled={sending} onClick={clearPhoto}><X size={17}/></button>
            </div>}
            {reading && <small role="status">Подготовка фото…</small>}
            <form className="composer" onSubmit={event => { event.preventDefault(); void send(draft); }}>
              <button type="button" className="icon-btn" aria-label={local?'Описать снимок персонажа':'Иллюстрация из чата'}
                disabled={pictureBusy} onClick={() => imagePrompt()}><Images size={21} /></button>
              {local && <>
                <input ref={photoInput} hidden type="file" aria-label="Фотография для чата" accept="image/png,image/jpeg,image/webp"
                  onChange={e=>{ const file=e.target.files?.[0]; e.target.value=''; if(file) void attach(file); }}/>
                <button className="icon-btn" type="button" aria-label="Прикрепить фото" title="Прикрепить фото"
                  disabled={sending||reading} onClick={()=>photoInput.current?.click()}><Camera size={20}/></button>
              </>}
              <textarea ref={composer} rows={1} disabled={sending} aria-label="Сообщение" placeholder={pictureMode==='new'?'Где, в чём и как снять персонажа…':discuss?'Что вам интересно на этом снимке?':attachment?'Добавьте подпись по желанию…':'Напишите сообщение…'} maxLength={4000} value={draft}
                onChange={event => changeDraft(event.target.value)} onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft); }
                }} />
              {chatJob ? <button className="send" type="button" aria-label={chatJob.stage === 'review' ? 'Пропустить пересказ' : 'Остановить ответ'} onClick={() => cancel(chatJob.id)}><Square size={16} fill="currentColor" /></button>
                : <button className="send" aria-label="Отправить" disabled={!canSend || pictureMode==='ask'}><ArrowUp size={21} /></button>}
            </form>
            <small>{local ? 'Локальный чат · фото и сообщения сохраняются на компьютере' : 'Демо-ответы создаёт MockProvider. Диалог хранится локально.'}</small>
          </div>
        </main>
        {panelOpen && <aside className="character-panel">
          <div className="panel-title"><span>Персонаж</span><button className="icon-btn" aria-label="Свернуть панель"
            onClick={togglePanel}><PanelRight size={17} /></button></div>
          <div className="portrait-card"><img src={portrait(character)} alt={character.references.length ? 'Локальный референс' : 'Демонстрационный портрет'} />
            <div><span className="pill"><span /> {local ? 'OLLAMA' : 'ДЕМО'}</span><h2>{character.name}, {character.age}</h2><p>{character.relationship || 'Ваш персонаж'}</p></div>
          </div>
          <p className="character-description">{character.biography || character.appearance || 'Дополните анкету персонажа в профиле.'}</p>
          <button className="button subtle full" onClick={() => go('profile')}><UserRound size={16} /> Открыть профиль <ArrowRight size={15} /></button>
          <div className="quick">
            <h3>Быстрые действия</h3>
            <button disabled={pictureBusy} onClick={() => imagePrompt(local?'Селфи в мягком свете':'Демо-селфи в мягком свете')}><Camera size={17} /> Селфи <ArrowRight size={14} /></button>
            <button disabled={pictureBusy} onClick={() => imagePrompt('Повседневный портрет у окна')}><UserRound size={17} /> Повседневный портрет <ArrowRight size={14} /></button>
            <button disabled={pictureBusy} onClick={() => imagePrompt('Вечерний образ в городе')}><Moon size={17} /> Вечерний образ <ArrowRight size={14} /></button>
            <button onClick={() => changeDraft('Давай начнём новую сцену в книжном кафе.')}><Sparkles size={17} /> Новая сюжетная сцена <ArrowRight size={14} /></button>
          </div>
        </aside>}
      </div>}
      {sceneAction && local && !chatSetup && <SceneDialog action={sceneAction} error={sceneError} busy={sending}
        close={()=>setSceneAction(undefined)} submit={notes=>void submitScene(sceneAction,notes)}/>}
      {chatSetup && activePersona && <ChatSetup persona={activePersona} portrait={character?.portrait_reference_id} configure={configurePhoto} config={local}
        preferred={lab.snapshot?.enabled ? lab.snapshot.preferences.selection : null}
        saved={async()=>{
          clearPhoto();
          const updated=await refresh();
          if(!configurePhoto || !updated.chat) {setPictureMode(''); setDiscuss('');}
          else if(!sceneAction) setNotice('Модель выбрана. Отправьте описание, чтобы создать фото.');
        }}
        close={saved=>{
          if(!saved && configurePhoto) {setSceneAction(undefined); setPictureMode('');}
          setChatSetup(false); setConfigurePhoto(false);
        }}/>}
      {preview && <Modal title="Фото в переписке" close={()=>setPreview('')}>
        <img className="modal-media" src={API+'/messages/'+preview+'/photo'} alt="Снимок в переписке"/>
        <button className="button subtle" disabled={!!chatJob || sending} onClick={()=>{
          if(window.confirm('Удалить фото и его техническое описание из чата? Сообщения и отдельные файлы в Галерее сохранятся.'))
            void mutate('/messages/'+preview+'/photo','DELETE').then(ok=>{if(ok){setPreview(''); if(discuss===preview)setDiscuss('');}});
        }}>Удалить фото</button>
      </Modal>}
      {imageDialog && <Modal title={local?'Иллюстрация из чата · демо':'Иллюстрация из чата'} close={() => setImageDialog(false)}>
        {!image.prompt && latest && <button className="button subtle small" onClick={() => setImage({ ...image,
          prompt: 'Нейтральная сцена по теме разговора: ' + latest.content.slice(0, 180),
        })}>Использовать контекст чата</button>}
        {imageForm}
      </Modal>}
    </div>
  </div></PhotoChatContext.Provider></ImageWorkspace.Provider>;
}

createRoot(document.getElementById('root')!).render(<App />);

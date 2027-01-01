import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { FaceCrop, initialCrop, type Photo } from './faceCrop';
import { readPhoto } from './faceDetail';
import type { Config } from './imageLab';
import { API, request, type ChatConfig } from './api';
import { ModelSelect } from './labTools';
import { Modal } from './views';

export function ChatSetup({ persona, portrait, config, preferred, close, saved, configure }: {
  persona: string; portrait?:string|null; configure:boolean; config?: ChatConfig|null; preferred?: string|null; close:()=>void; saved:()=>Promise<unknown>;
}) {
  const [model, setModel] = useState(config?.model || '');
  const [vision, setVision] = useState(config?.vision || '');
  const [catalog, setCatalog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recipe,setRecipe] = useState(!!config?.pictures?.recipe);
  const [images, setImages] = useState<Config>();
  const [picture, setPicture] = useState(config?.pictures?.model || '');
  const [helper, setHelper] = useState(config?.pictures?.helper || '');
  const [crop, setCrop] = useState(config?.pictures?.portrait === portrait ? config?.pictures?.crop : null);
  const [photo, setPhoto] = useState<Photo>();
  const binding = images?.models[picture];
  async function loadImages() {
    setError('');
    try { setImages(await request<Config>('/lab/images')); }
    catch (e) { setError((e as Error).message); }
  }
  async function selectFace() {
    if (!portrait) return;
    setBusy(true); setError('');
    try {
      const file = await readPhoto(API+'/references/'+portrait,16000000);
      setPhoto(file); setCrop(crop || initialCrop(file));
    } catch { setError('Не удалось открыть основной портрет. Проверьте профиль.'); }
    finally { setBusy(false); }
  }
  async function apply(local:boolean) {
    setBusy(true); setError('');
    try {
      await request('/chat/settings', 'PUT', {
        ...(local && picture ? {pictures:{model:picture, recipe, helper:helper||null, ...(crop?{portrait,crop}:{})}} : {}),
        persona_id:persona, model:local?model:null, vision:local && vision?vision:null,
      });
      await saved();
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <Modal title="Модели чата" close={()=>{ if (!busy) close(); }}>
    <div className="form-section chat-setup">
      <p className="muted fine">Настройки для этого персонажа. Нажмите «Обновить список», чтобы увидеть установленные модели.</p>
      <ModelSelect value={model} set={setModel} disabled={busy} selected={preferred} catalog={setCatalog}/>
      <label>Модель зрения<select value={vision} disabled={busy} onChange={e=>setVision(e.target.value)}>
        <option value="">Та же модель</option>
        {vision && !catalog.includes(vision) && <option value={vision}>{vision}</option>}
        {catalog.map(name=><option key={name}>{name}</option>)}
      </select></label>
      <small>Зрение описывает фотографию. Собеседник получает описание, вашу подпись, профиль персонажа и доступную историю. Фото и переписка сохраняются локально.</small>
      <small>Без фото достаточно текстовой модели. Если у неё нет зрения, выберите для снимков отдельную модель с поддержкой изображений.</small>
      <details className="picture-settings" open={configure || undefined} onToggle={e=>{
        if(e.currentTarget.open && !images) void loadImages();
      }}>
        <summary>Фото персонажа · {picture?'настроено':'выбрать модель'}</summary>
        <div className="form-section">
          <small>Попросите фото в чате. Помощник составит промт по внешности, стилю и последним репликам. Оригинал останется в Галерее, копия — в переписке.</small>
          <label>Модель Студии<select value={picture} disabled={busy} onChange={e=>{
            setPicture(e.target.value); setCrop(null); setPhoto(undefined);
          }}>
            <option value="">Не выбрана</option>
            {picture && !binding && <option value={picture}>{picture}{images?' · недоступна':''}</option>}
            {Object.entries(images?.models||{}).map(([id,item])=><option key={id} value={id}>
              {item.display_name || item.components.checkpoint || item.components.diffusion_model || id}
            </option>)}
          </select></label>
          {images && !Object.keys(images.models).length &&
            <small>Откройте «Тестирование ИИ» → «Изображения», выберите модель и нажмите «Сохранить настройки модели».</small>}
          {picture && <>
            <label>Помощник для фото<select value={helper} disabled={busy} onChange={e=>setHelper(e.target.value)}>
              <option value="">Модель собеседника</option>
              {helper && !catalog.includes(helper) && <option>{helper}</option>}
              {catalog.map(name=><option key={name}>{name}</option>)}
            </select></label>
            <label className="check"><input type="checkbox" checked={recipe} disabled={busy}
              onChange={e=>setRecipe(e.target.checked)}/>Сохранить промт, имя персонажа и параметры в Галерее</label>
            {binding && <small>{images?.profiles[binding.profile]?.label} · {binding.memory_mode==='conserve'?'Экономия VRAM с RAM':binding.memory_mode==='balanced'?'GPU и RAM':'Только GPU'} · параметры из Студии. Точное сходство не гарантировано.</small>}
            {binding?.profile==='illustrious' && portrait ? <>
              <div className="actions">
                <button className="button subtle" disabled={busy} onClick={()=>void selectFace()}>{crop?'Изменить область лица':'Использовать основной портрет'}</button>
                {crop && <button className="button subtle" disabled={busy} onClick={()=>setCrop(null)}>Без портрета</button>}
              </div>
              {crop && photo && <FaceCrop photo={photo} crop={crop} set={setCrop} disabled={busy}/>}
              <small>{crop?'IP-Adapter Plus SDXL · сцена 25 %, лицо 80 %, перерисовка 40 %, 768 × 768.':'Можно добавить сходство с портретом в два прохода. Понадобятся IP-Adapter Plus SDXL и CLIP Vision.'}</small>
            </> : <small>Используем текст внешности из профиля. Для двух проходов нужны основной портрет и Illustrious / SDXL.</small>}
          </>}
        </div>
      </details>
      {catalog.length>0 && helper && picture && !catalog.includes(helper) &&
        <small role="alert">Помощник для фото отсутствует в списке. Выберите доступную модель.</small>}
      {error && <div role="alert" className="lab-alert">{error}</div>}
      <div className="actions">
        <button className="button primary" disabled={busy || !model || (configure && !binding) || !!vision && !!catalog.length && !catalog.includes(vision)}
          onClick={()=>void apply(true)}><MessageCircle size={16}/>Включить Ollama</button>
        {config && !configure && <button className="button subtle" disabled={busy} onClick={()=>void apply(false)}>Вернуться в демо</button>}
      </div>
    </div>
  </Modal>;
}

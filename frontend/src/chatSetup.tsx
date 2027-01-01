import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { FaceCrop, initialCrop, type Photo } from './faceCrop';
import { readPhoto } from './faceDetail';
import type { Config } from './imageLab';
import { API, request, type ChatConfig, type FaceAdapter } from './api';
import { ModelSelect } from './labTools';
import { Modal } from './views';

export function ChatSetup({ persona, portrait, config, preferred, close, saved, configure }: {
  persona: string; portrait?:string|null; configure:boolean; config?: ChatConfig|null; preferred?: string|null; close:(saved?:boolean)=>void; saved:()=>Promise<unknown>;
}) {
  const [model, setModel] = useState(config?.model || '');
  const [vision, setVision] = useState(config?.vision || '');
  const [catalog, setCatalog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recipe,setRecipe] = useState(!!config?.pictures?.recipe);
  const [features,setFeatures] = useState(config?.pictures?.features || '');
  const [adapter,setAdapter] = useState<FaceAdapter>(config?.pictures?.adapter || 'plus');
  const [strength,setStrength] = useState(config?.pictures?.strength ?? 80);
  const [denoise,setDenoise] = useState(config?.pictures?.denoise ?? 40);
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
        ...(local && picture ? {pictures:{model:picture, recipe, features:features.trim(), helper:helper||null, ...(crop?{portrait,crop,adapter,strength,denoise}:{})}} : {}),
        persona_id:persona, model:local?model:null, vision:local && vision?vision:null,
      });
      await saved();
      close(true);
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
            <label>Закреплённые черты внешности<input maxLength={320} disabled={busy} value={features}
              placeholder="green eyes, freckles, curly brown hair" onChange={e=>setFeatures(e.target.value)}/></label>
            <small>Необязательно. Эти слова на английском будут в начале каждого промта для сцены и лица. Одежду и позу лучше указать в просьбе.</small>
            <label className="check"><input type="checkbox" checked={recipe} disabled={busy}
              onChange={e=>setRecipe(e.target.checked)}/>Сохранить промт, имя персонажа и параметры в Галерее</label>
            {binding && <small>{images?.profiles[binding.profile]?.label} · {binding.memory_mode==='conserve'?'Экономия VRAM с RAM':binding.memory_mode==='balanced'?'GPU и RAM':'Только GPU'} · параметры из Студии. Точное сходство не гарантировано.</small>}
            {binding?.profile==='illustrious' && portrait ? <>
              <div className="actions">
                <button className="button subtle" disabled={busy} onClick={()=>void selectFace()}>{crop?'Изменить область лица':'Использовать основной портрет'}</button>
                {crop && <button className="button subtle" disabled={busy} onClick={()=>setCrop(null)}>Без портрета</button>}
              </div>
              {crop && photo && <FaceCrop photo={photo} crop={crop} set={setCrop} disabled={busy}/>}
              {crop ? <>
                <small>Сцена · Plus SDXL, 25 %. Лицо · 768 × 768. Для сравнения промты, параметры и рамка лица сохраняются в чате.</small>
                <label>Адаптер для лица<select value={adapter} disabled={busy} onChange={e=>setAdapter(e.target.value as FaceAdapter)}>
                  <option value="plus">IP-Adapter Plus</option>
                  <option value="plus_face">IP-Adapter Plus Face</option>
                </select></label>
                {adapter==='plus_face' && !images?.face_files?.some(f=>f.optional && f.ok) &&
                  <small className="lab-alert">Для Plus Face проверьте ip-adapter-plus-face_sdxl_vit-h.safetensors в Models/Face.</small>}
                <label>Влияние на лицо · {strength} %<input type="range" min={5} max={95} step={5}
                  value={strength} disabled={busy} onChange={e=>setStrength(e.target.valueAsNumber)}/></label>
                <label>Сила перерисовки · {denoise} %<input type="range" min={10} max={80} step={5}
                  value={denoise} disabled={busy} onChange={e=>setDenoise(e.target.valueAsNumber)}/></label>
                <small>Высокая перерисовка может изменить мимику и освещение.</small>
              </> : <small>Можно добавить сходство с портретом в два прохода. Понадобятся IP-Adapter Plus SDXL и CLIP Vision.</small>}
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

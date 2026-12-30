import { PortraitPicker, portraitUrl, type Card } from './looks';
import { useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { FaceCrop, FaceFiles, initialCrop } from './faceCrop';
import type { FaceFile, Photo, Crop } from './faceCrop';

import { defaults, DetailOptions, readPhoto, readScene, type Detail } from './faceDetail';

export type Reference = Photo & {
  portraitName?:string; detail: Detail; mode: 'frame' | 'face'; frameStrength: number; faceStrength: number; crop: Crop;
};

export const strength = (ref: Reference) => ref.mode === 'frame' ? ref.frameStrength :
  ref.detail.mode === 'auto' ? ref.detail.sceneStrength : ref.faceStrength;

export function ReferenceInput({ value, set, disabled, width, height, busy, resultUrl, files, refresh }: {
  value?: Reference; set: (item?: Reference) => void; disabled: boolean;
  files: FaceFile[]; refresh: () => void; resultUrl?: string; width: number; height: number; busy: (v: boolean) => void;
}) {
  const [issue, setIssue] = useState('');
  async function pick(source: File | string, card?:Card) {
    if(card && value && !window.confirm('Заменить референс и его настройки портретом из анкеты?'))return;
    setIssue('');
    busy(true);
    try {
      const photo = await readPhoto(source, 16000000);
      if ((card || value?.mode === 'face') && Math.min(photo.width, photo.height) < 32) throw new Error();
      if(card) {
        set({...photo,portraitName:card.name,detail:{...defaults,mode:'auto'},mode:'face',
          frameStrength:45,faceStrength:60,crop:initialCrop(photo)});
        return;
      }
      set({ ...photo, detail:value?.detail ?? defaults, mode:value?.mode ?? 'frame', frameStrength:value?.frameStrength ?? 45,
        faceStrength:value?.faceStrength ?? 60, crop:initialCrop(photo) });
    } catch {
      setIssue('Не удалось загрузить референс. Нужен статичный PNG, JPEG или WebP до 8 МиБ и 16 Мп.'
        + (value ? ' Оставлен предыдущий референс.' : ''));
    } finally { busy(false); }
  }
  function edit(patch: Partial<Detail>) {
    if (value) set({...value, detail:{...value.detail,...patch}});
  }
  async function pickScene(source: File | string) {
    setIssue('');
    busy(true);
    try { edit({scene:await readScene(source)}); }
    catch { setIssue('Проверьте сцену. Нужен PNG, JPEG или WebP от 32 пикселей до 4 Мп и 8 МиБ.'); }
    finally { busy(false); }
  }
  return <div className="lab-reference">
    <div className="reference-actions">
      <label className="button subtle small">
        <ImagePlus size={16}/>{value ? 'Заменить референс' : 'Добавить референс'}
        <input type="file" aria-label="Файл референса" accept="image/png,image/jpeg,image/webp" disabled={disabled}
          onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void pick(file);
          }}/>
      </label>
      <PortraitPicker label="Портрет из анкеты" disabled={disabled} choose={card=>void pick(portraitUrl(card),card)}/>
      {resultUrl && <button type="button" className="text-button" disabled={disabled}
        onClick={() => void pick(resultUrl)}>Взять последний результат</button>}
      {value && <button className="text-button" type="button" disabled={disabled}
        onClick={() => {set(); setIssue('');}}><Trash2 size={15}/> Убрать</button>}
    </div>
    {issue && <small className="lab-alert" role="alert">{issue}</small>}
    {value && <>
      {value.portraitName && <small>Портрет · {value.portraitName}. {value.mode==='face' && 'Выделите одно лицо квадратом. '}
        При смене текста портрет остаётся подключённым.</small>}
      <div className="face-tabs" role="group" aria-label="Назначение референса">
        <button type="button" disabled={disabled} aria-pressed={value.mode === 'frame'}
          onClick={() => set({...value, mode:'frame'})}>Весь кадр</button>
        <button type="button" disabled={disabled || Math.min(value.width,value.height)<32}
          aria-pressed={value.mode === 'face'} onClick={() => set({...value, mode:'face'})}>Лицо</button>
      </div>
      {value.mode === 'face' ? <>
        <strong>Лицо на референсе</strong>
        <FaceCrop photo={value} crop={value.crop} disabled={disabled} set={crop => set({...value,crop})}/>
        <FaceFiles files={files} refresh={refresh} disabled={disabled}/>
        <DetailOptions value={value.detail} set={edit} disabled={disabled} pick={pickScene} resultUrl={resultUrl}/>
      </> : <div className="reference-frame">
        <img src={value.url} alt="Кадрирование референса" style={{aspectRatio: (width || 1) + '/' + (height || 1)}}/>
        <small>SDXL img2img сохраняет композицию исходного кадра. Обрезка по центру.</small>
      </div>}
      {(value.mode === 'frame' || value.detail.mode === 'single') && <label>{value.mode === 'face' ? 'Влияние лица' : 'Влияние референса'} · {strength(value)} %
        <input type="range" min="5" max="95" step="5" value={strength(value)} disabled={disabled}
          onChange={e => set({...value, [value.mode === 'face' ? 'faceStrength' : 'frameStrength']: e.target.valueAsNumber})}/>
      </label>}
      {value.mode === 'face' && <small>Из референса в ComfyUI попадёт только выделенная область. Точное сходство не гарантировано. При смене режима Velvet перезапустит свой ComfyUI.</small>}
    </>}
    <small className="muted">Эксперимент · Illustrious / SDXL. Можно использовать весь кадр или выделить лицо.
      Используйте свои или разрешённые изображения. Обработка локальная.</small>
  </div>;
}

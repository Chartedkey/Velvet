import { useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { FaceCrop, FaceFiles, initialCrop } from './faceCrop';
import type { FaceFile, Photo, Crop } from './faceCrop';

export type Reference = Photo & {
  mode: 'frame' | 'face'; frameStrength: number; faceStrength: number; crop: Crop;
};

export const strength = (ref: Reference) => ref.mode === 'face' ? ref.faceStrength : ref.frameStrength;

export function ReferenceInput({ value, set, disabled, width, height, busy, resultUrl, files, refresh }: {
  value?: Reference; set: (item?: Reference) => void; disabled: boolean;
  files: FaceFile[]; refresh: () => void; resultUrl?: string; width: number; height: number; busy: (v: boolean) => void;
}) {
  const [issue, setIssue] = useState('');
  async function pick(source: File | string) {
    setIssue('');
    busy(true);
    try {
      let file: Blob;
      if (typeof source === 'string') {
        const response = await fetch(source, { redirect: 'error' });
        if (!response.ok) throw new Error();
        file = await response.blob();
      } else file = source;
      if (!file.size || file.size > 8 * 1024 ** 2 || !['image/png','image/jpeg','image/webp'].includes(file.type)) {
        throw new Error();
      }
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reader.onabort = reject;
        reader.readAsDataURL(file);
      });
      const preview = new Image();
      preview.src = url;
      await preview.decode();
      if (preview.naturalWidth * preview.naturalHeight > 16000000) throw new Error();
      const photo = {url, width:preview.naturalWidth, height:preview.naturalHeight};
      if (value?.mode === 'face' && Math.min(photo.width, photo.height) < 32) throw new Error();
      set({ ...photo, mode:value?.mode ?? 'frame', frameStrength:value?.frameStrength ?? 45,
        faceStrength:value?.faceStrength ?? 60, crop:initialCrop(photo) });
    } catch {
      setIssue('Не удалось загрузить референс. Нужен статичный PNG, JPEG или WebP до 8 МиБ и 16 Мп.'
        + (value ? ' Оставлен предыдущий референс.' : ''));
    } finally { busy(false); }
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
      {resultUrl && <button type="button" className="text-button" disabled={disabled}
        onClick={() => void pick(resultUrl)}>Взять последний результат</button>}
      {value && <button className="text-button" type="button" disabled={disabled}
        onClick={() => {set(); setIssue('');}}><Trash2 size={15}/> Убрать</button>}
    </div>
    {issue && <small className="lab-alert" role="alert">{issue}</small>}
    {value && <>
      <div className="face-tabs" role="group" aria-label="Назначение референса">
        <button type="button" disabled={disabled} aria-pressed={value.mode === 'frame'}
          onClick={() => set({...value, mode:'frame'})}>Весь кадр</button>
        <button type="button" disabled={disabled || Math.min(value.width,value.height)<32}
          aria-pressed={value.mode === 'face'} onClick={() => set({...value, mode:'face'})}>Лицо</button>
      </div>
      {value.mode === 'face' ? <>
        <FaceCrop photo={value} crop={value.crop} disabled={disabled} set={crop => set({...value,crop})}/>
        <FaceFiles files={files} refresh={refresh} disabled={disabled}/>
      </> : <div className="reference-frame">
        <img src={value.url} alt="Кадрирование референса" style={{aspectRatio: (width || 1) + '/' + (height || 1)}}/>
        <small>SDXL img2img сохраняет композицию исходного кадра. Обрезка по центру.</small>
      </div>}
      <label>{value.mode === 'face' ? 'Влияние лица' : 'Влияние референса'} · {strength(value)} %
        <input type="range" min="5" max="95" step="5" value={strength(value)} disabled={disabled}
          onChange={e => set({...value, [value.mode === 'face' ? 'faceStrength' : 'frameStrength']: e.target.valueAsNumber})}/>
      </label>
      {value.mode === 'face' && <small>В ComfyUI попадёт только выделенная область. Одежду, позу и место задайте в промте.
        Влияние действует на весь результат. Точное сходство не гарантировано. При смене режима Velvet перезапустит свой ComfyUI.</small>}
    </>}
    <small className="muted">Эксперимент · Illustrious / SDXL. Можно использовать весь кадр или выделить лицо.
      Используйте свои или разрешённые изображения. Обработка локальная.</small>
  </div>;
}

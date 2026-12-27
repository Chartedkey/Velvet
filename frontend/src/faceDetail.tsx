import { ImagePlus } from 'lucide-react';
import { FaceCrop, initialCrop } from './faceCrop';
import type { Crop, Photo } from './faceCrop';

export type Detail = {
  mode: 'single' | 'auto' | 'manual'; sceneStrength: number; strength: number; denoise: number;
  adapter: 'plus' | 'plus_face'; resolution: number; prompt: string; negative?: string; scene?: Photo & {crop: Crop};
};

export const defaults: Detail = {
  mode:'single', adapter:'plus', sceneStrength:25, strength:80, denoise:40, resolution:768, prompt:'natural facial expression, detailed eyes',
};

export async function readPhoto(source: File | string, maxPixels: number): Promise<Photo> {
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
  if (preview.naturalWidth * preview.naturalHeight > maxPixels) throw new Error();
  return {url, width:preview.naturalWidth, height:preview.naturalHeight};
}

export async function readScene(source: File | string, crop?: Crop) {
  const photo = await readPhoto(source, 4000000);
  if (Math.min(photo.width,photo.height) < 32) throw new Error();
  return {...photo, crop:crop || initialCrop(photo, true)};
}

export function detailParams(settings: Detail) {
  const {strength, denoise, resolution, prompt, scene, mode} = settings;
  if (mode === 'single') return undefined;
  return { strength, denoise, resolution, prompt, negative:settings.negative, adapter:settings.adapter,
    ...(mode === 'manual' && scene ? {scene:{data:scene.url.split(',')[1], crop:scene.crop}} : {}) };
}

export function DetailOptions({value, set, disabled, pick, resultUrl}: {
  value: Detail; set: (patch: Partial<Detail>) => void; disabled: boolean;
  pick: (source: File | string) => void; resultUrl?: string;
}) {
  const {mode, scene} = value;
  return <div className="detail-options">
    <label>Обработка лица<select value={mode} disabled={disabled}
      onChange={e => set({mode:e.target.value as Detail['mode']})}>
      <option value="single">Один проход</option>
      <option value="auto">Два прохода · сцена и лицо</option>
      <option value="manual">Только лицо · готовая сцена</option>
    </select></label>
    {mode === 'single' && <small>Влияние референса распространяется на весь кадр.</small>}
    {mode === 'auto' && <>
      <strong>1 · Создать сцену</strong>
      <label>Влияние на сцену · {value.sceneStrength} %
        <input type="range" min="5" max="95" step="5" disabled={disabled} value={value.sceneStrength}
          onChange={e => set({sceneStrength:e.target.valueAsNumber})}/>
      </label>
      <small>Сохраним первый кадр отдельно. Для второго прохода Velvet ищет одно лицо анфас.
        Если выбор неоднозначен, можно будет указать лицо вручную.</small>
    </>}
    {mode === 'manual' && <>
      <strong>Сцена для обработки</strong>
      <div className="reference-actions">
        <label className="button subtle small">
          <ImagePlus size={16}/>{scene ? 'Заменить сцену' : 'Загрузить сцену'}
          <input type="file" aria-label="Файл готовой сцены" accept="image/png,image/jpeg,image/webp" disabled={disabled}
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) pick(file);
            }}/>
        </label>
        {resultUrl && <button type="button" className="text-button" disabled={disabled}
          onClick={() => pick(resultUrl)}>Взять последний кадр</button>}
        {scene && <button type="button" className="text-button" disabled={disabled}
          onClick={() => set({scene:undefined})}>Убрать сцену</button>}
      </div>
      {scene ? <>
        <FaceCrop target photo={scene} crop={scene.crop} set={crop => set({scene:{...scene,crop}})} disabled={disabled}/>
        <small>Итоговый кадр {scene.width} × {scene.height}. Повторная обработка всегда начинается с этой сцены.</small>
      </> : <small>Выберите готовый кадр. Подойдёт непрозрачный PNG, JPEG или WebP до 8 МиБ и 4 Мп.</small>}
    </>}
    {mode !== 'single' && <>
      <strong>{mode === 'auto' ? '2 · ' : ''}Обработать лицо</strong>
      <label>Адаптер для лица<select value={value.adapter} disabled={disabled}
        onChange={e => set({adapter:e.target.value as Detail['adapter']})}>
        <option value="plus">IP-Adapter Plus · стандартный</option>
        <option value="plus_face">IP-Adapter Plus Face · для портретов</option>
      </select></label>
      {value.adapter === 'plus_face' && <small>Для Plus Face нужен дополнительный файл в Models\Face.
        Ссылка есть в списке компонентов выше. {mode === 'auto' && 'Первый проход использует обычный Plus.'}</small>}
      <label>Промт для лица<textarea rows={2} maxLength={4096} required value={value.prompt} disabled={disabled}
        onChange={e => set({prompt:e.target.value})}/></label>
      <label className="check"><input type="checkbox" checked={value.negative !== undefined} disabled={disabled}
        onChange={e => set({negative:e.target.checked ? '' : undefined})}/>Отдельные исключения для лица</label>
      {value.negative !== undefined
        ? <label>Негативный промт для лица<textarea rows={2} maxLength={4096} value={value.negative} disabled={disabled}
            placeholder="Пустое поле — без исключений" onChange={e => set({negative:e.target.value})}/></label>
        : <small>Для лица используется общий негативный промт.</small>}
      <label>Влияние на лицо · {value.strength} %
        <input type="range" min="5" max="95" step="5" value={value.strength} disabled={disabled}
          onChange={e => set({strength:e.target.valueAsNumber})}/>
      </label>
      <label>Сила перерисовки · {value.denoise} %
        <input type="range" min="10" max="80" step="5" value={value.denoise} disabled={disabled}
          onChange={e => set({denoise:e.target.valueAsNumber})}/>
      </label>
      <small>Чем выше сила перерисовки, тем сильнее могут измениться выражение и освещение.</small>
      <label>Размер фрагмента<select value={value.resolution} disabled={disabled}
        onChange={e => set({resolution:Number(e.target.value)})}>
        {[512,768,1024].map(n => <option value={n} key={n}>{n} × {n}</option>)}
      </select></label>
    </>}
  </div>;
}

export function FaceComparison({before, after, crop}: {before: string; after: string; crop: Crop}) {
  const {x,y,side} = crop;
  return <div className="face-comparison">
    {[before, after].map((url, i) => <div key={i}>
      <div className="face-preview">
        <img src={url} alt={i ? 'Лицо после обработки' : 'Лицо до обработки'}
          style={{left:-x/side*100+'%',top:-y/side*100+'%'}}
          onLoad={e => {e.currentTarget.style.width = e.currentTarget.naturalWidth/side*100 + '%';}}/>
      </div>
      <small>{i ? 'После обработки' : 'До обработки'}</small>
    </div>)}
  </div>;
}

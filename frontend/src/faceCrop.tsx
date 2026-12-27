import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Check, Copy, RotateCcw } from 'lucide-react';

export type Crop = { x: number; y: number; side: number };
export type Photo = { url: string; width: number; height: number };
export type FaceFile = { optional?: boolean; name: string; ok: boolean; url: string };
const limit = (value: number, max: number) => Math.round(Math.max(0, Math.min(value, max)));

export function initialCrop({width, height}: Photo, target = false): Crop {
  const side = Math.max(32, Math.round(Math.min(width, height) * (target ? 0.2 : 0.6)));
  return {x: Math.round((width - side) / 2), y: Math.round((height - side) / 6), side};
}

export function FaceCrop({ photo, crop, set, disabled, target }: {
  target?: boolean;
  photo: Photo; crop: Crop; set: (crop: Crop) => void; disabled: boolean;
}) {
  const {width, height} = photo;
  const {x, y, side} = crop;
  const drag = useRef<{id: number; dx: number; dy: number} | null>(null);
  const max = Math.min(width, height);
  function move(left: number, top: number, size = side) {
    set({x: limit(left, width - size), y: limit(top, height - size), side: size});
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    if (disabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - rect.left) * width / rect.width;
    const py = (e.clientY - rect.top) * height / rect.height;
    if (e.type === 'pointerdown') {
      if (!e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const inside = px >= x && px <= x + side && py >= y && py <= y + side;
      drag.current = {id:e.pointerId, dx:inside ? px - x : side / 2, dy:inside ? py - y : side / 2};
    }
    const d = drag.current;
    if (d && e.pointerId === d.id) move(px - d.dx, py - d.dy);
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (disabled || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return;
    const step = e.shiftKey ? 1 : Math.max(1, Math.round(side / 30));
    e.preventDefault();
    move(x + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0),
      y + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0));
  }
  return <div className="face-editor">
    <div className="face-stage" role="group" tabIndex={disabled ? -1 : 0}
      aria-label={target ? 'Лицо на готовой сцене. Перемещайте овал стрелками или мышью' :
        'Область лица. Перемещайте рамку стрелками или мышью'} onKeyDown={keys}
      onPointerDown={pointer} onPointerMove={pointer} onLostPointerCapture={() => {drag.current = null;}}
      style={{width: 'min(100%, ' + (target ? 440 : 336) * width / height + 'px)'}}>
      <img src={photo.url} draggable={false} alt={target ? 'Готовая сцена' : 'Исходный референс'}/>
      <span className={target ? 'face-selection face-oval' : 'face-selection'} style={{left:x/width*100+'%', top:y/height*100+'%',
        width:side/width*100+'%', height:side/height*100+'%'}}/>
    </div>
    <div className="face-controls">
      <div className="face-preview">
        <img src={photo.url} alt={target ? 'Лицо для обработки' : 'Выделенная область лица'} style={{width:width/side*100+'%',
          left:-x/side*100+'%', top:-y/side*100+'%'}}/>
      </div>
      <label>{target ? 'Размер овала' : 'Размер рамки'} · {side} пикс.
        <input type="range" min="32" max={max} value={side} disabled={disabled || max === 32}
          onChange={e => {
            const size = e.target.valueAsNumber;
            move(x + (side-size)/2, y + (side-size)/2, size);
          }}/>
      </label>
      <button type="button" className="text-button" disabled={disabled} onClick={() => set(initialCrop(photo,target))}>
        <RotateCcw size={14}/> {target ? 'Сбросить овал' : 'Сбросить рамку'}
      </button>
      <small>{target ? 'Наведите овал на лицо. За его пределами пиксели сохранятся.' :
        'Перетащите рамку на лицо. Оставьте внутри важные черты и уши, уберите одежду и фон.'}</small>
    </div>
  </div>;
}

export function FaceFiles({files, refresh, disabled}: {
  files: FaceFile[]; refresh: () => void; disabled: boolean;
}) {
  const [copied, setCopied] = useState('');
  const [fallback, setFallback] = useState('');
  const ready = files.length > 0 && files.every(f => f.ok);
  async function copy(file: FaceFile) {
    setFallback(''); setCopied('');
    try { await navigator.clipboard.writeText(file.url); setCopied(file.name); }
    catch { setFallback(file.url); }
  }
  return <details className="face-files" open={!ready}>
    <summary>{ready ? 'Компоненты найдены · IP-Adapter Plus SDXL' : 'Нужны компоненты IP-Adapter Plus SDXL'}</summary>
    <small>Сохраните {files.some(f => f.optional) ? 'четыре файла' : 'три файла'} в <b>Models\Face</b> внутри папки Velvet. Создайте папку Face, если её нет.
      ZIP распаковывать не нужно. Общий размер около {files.some(f => f.optional) ? '3,93' : '3,14'} ГиБ.</small>
    {files.map(file => <div key={file.name}>
      <small>{file.ok ? '✓ ' : 'Проверьте · '}{file.optional && 'Plus Face · '}{file.name}</small>
      <button type="button" className="text-button" onClick={() => void copy(file)}>
        {copied === file.name ? <><Check size={14}/> Скопировано</> : <><Copy size={14}/> Скопировать ссылку</>}
      </button>
    </div>)}
    {fallback && <input readOnly value={fallback} onFocus={e => e.target.select()} aria-label="Ссылка на компонент"/>}
    <small>Перед генерацией Velvet сверит файлы и разрешит ComfyUI загрузить только проверенное расширение cubiq.
      Первый запуск может занять больше времени.</small>
    <button className="button subtle small" type="button" onClick={refresh} disabled={disabled}>Проверить файлы</button>
  </details>;
}

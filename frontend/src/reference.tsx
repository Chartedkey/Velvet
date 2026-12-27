import { useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';

export type Reference = { url: string; strength: number };

export function ReferenceInput({ value, set, disabled, width, height, busy, resultUrl }: {
  value?: Reference; set: (item?: Reference) => void; disabled: boolean;
  resultUrl?: string; width: number; height: number; busy: (v: boolean) => void;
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
      set({ url, strength: value?.strength ?? 45 });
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
    {value && <div className="reference-frame">
      <img src={value.url} alt="Кадрирование референса" style={{aspectRatio: (width || 1) + '/' + (height || 1)}}/>
      <div>
        <label>Влияние референса · {value.strength} %
          <input type="range" min="5" max="95" step="5" value={value.strength} disabled={disabled}
            onChange={e => set({...value, strength: e.target.valueAsNumber})}/>
        </label>
        <small>Чем выше значение, тем ближе результат к исходному кадру. Обрезка по центру.</small>
      </div>
    </div>}
    <small className="muted">Эксперимент · SDXL img2img. Меняет весь кадр, сходство лица не гарантировано.
      Используйте свои или разрешённые изображения. Временная копия передаётся локальному ComfyUI.</small>
  </div>;
}

import type { Restore } from './gallery';
import { Aperture, RectangleHorizontal, RectangleVertical, Settings2, Square } from 'lucide-react';

export type Studio = { restore?: Restore; dismiss: () => void; configure: () => void; queue: { id: string }[] };
type Size = { width: number; height: number };

export function StudioModes({ advanced, change, configure }: {
  advanced: boolean; change: (advanced: boolean) => void; configure: () => void;
}) {
  return <div className="studio-bar">
    <div className="segmented" role="group" aria-label="Режим Студии">
      <button type="button" aria-pressed={!advanced} onClick={() => change(false)}>Простой</button>
      <button type="button" aria-pressed={advanced} onClick={() => change(true)}>Расширенный</button>
    </div>
    <button className="text-button" type="button" onClick={configure}><Settings2 size={16}/>Настроить модели</button>
  </div>;
}

export function FrameChoices({ size, preset, set, disabled }: {
  size: Size; preset: Size; set: (size: Size) => void; disabled: boolean;
}) {
  const { width, height } = preset;
  const short = width === height ? Math.max(256, Math.round(width * 0.75 / 16) * 16) : Math.min(width, height);
  const long = Math.max(width, height);
  const side = Math.round(Math.sqrt(width * height) / 16) * 16;
  const choices = [
    { label: 'Вертикаль', Icon: RectangleVertical, width: short, height: long },
    { label: 'Квадрат', Icon: Square, width: side, height: side },
    { label: 'Горизонталь', Icon: RectangleHorizontal, width: long, height: short },
  ];
  return <div>
    <div className="studio-bar"><strong>Формат кадра</strong>
      <small className="muted">{size.width || '—'} × {size.height || '—'}</small></div>
    <div className="segmented frame-choices" role="group" aria-label="Формат кадра">
      {choices.map(({ label, Icon, width, height }) =>
        <button type="button" key={label} disabled={disabled} title={width + ' × ' + height}
          aria-pressed={width === size.width && height === size.height} onClick={() => set({width, height})}>
          <Icon size={16}/>{label}</button>)}
    </div>
  </div>;
}

export function EmptyFrame({ width, height }: Size) {
  const ratio = width && height ? width / height : 1;
  return <div className="empty-frame">
    <div style={{ aspectRatio: ratio, width: 'min(88%, ' + 35 * ratio + 'vh)' }}>
      <Aperture size={36} strokeWidth={1.2}/>
    </div>
    <small>Здесь появится ваш кадр</small>
  </div>;
}

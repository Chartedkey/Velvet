import { useState } from 'react';
import { API, request } from './api';

import type { Outfit } from './looks';

export interface Persona {
  outfits: Outfit[];
  portrait_reference_id: string | null;
  id: string;
  name: string;
  description: string;
  biography: string;
  greeting: string | null;
  system_prompt: string;
  appearance_prompt: string;
  visual_style_prompt: string;
  reference_images: string[];
  avatar_path: string | null;
  chat_model_id: string | null;
  image_model_id: string | null;
  workflow_id: string | null;
  temperature: number | null;
  context_length: number | null;
  memory_config: { enabled: boolean; suggest?: boolean; max_messages: number };
  reference_ids: string[];
  avatar_reference_id: string | null;
  version: number;
}

export type ModelField = 'chat_model_id' | 'image_model_id' | 'workflow_id';
export interface PersonaDetail {
  persona: Persona;
  effective: Record<string, string | number | null>;
  errors: Partial<Record<ModelField, string>>;
}

interface Option { id: string; label?: string; enabled?: boolean; provider?: string; demo?: boolean }
export interface Catalog {
  registry: { llm_models: Option[]; image_models: Option[]; workflows: Option[] };
  defaults: Record<string, string | number | null>;
}

export interface Directory { active_id: string | null; items: { id: string; name: string }[] }

export function PersonaDirectory({ directory, active, onChange, pending, disabled, assist }: {
  directory: Directory;
  assist?: (name: string) => void;
  active: string;
  onChange: (path: string, body?: unknown) => void;
  pending: boolean;
  disabled: boolean;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  return <section className="surface form-section persona-directory">
    <div className="persona-directory-row">
      <label>Активный персонаж<select disabled={pending || disabled} value={active}
        onChange={event => onChange('/personas/' + event.target.value + '/activate')}>
        {directory.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <div className="actions">
        <button className="button subtle" disabled={pending || disabled} onClick={() => setCreating(!creating)}>Новый персонаж</button>
        <button className="button subtle" disabled={pending || disabled} onClick={() => onChange('/personas/' + active + '/duplicate')}>Дублировать</button>
        <label className="button subtle persona-import">Импорт JSON<input type="file" accept=".json,application/json" aria-label="Импорт JSON"
          disabled={pending || disabled} onChange={async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onChange('/personas/import', file);
          }} /></label>
        <a className="button subtle" href={API + '/personas/' + active + '/export'} download>Экспорт JSON</a>
      </div>
    </div>
    {creating && <form className="persona-directory-row" onSubmit={event => {
      event.preventDefault();
      onChange('/personas', { name, greeting: 'Привет! О чём поговорим?' });
    }}>
      <label>Имя нового персонажа<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="actions">
        <button className="button primary" disabled={pending || disabled}>Создать</button>
        {assist && <button type="button" className="button subtle" disabled={pending || disabled}
          onClick={() => assist(name.trim())}>Создать с помощником</button>}
      </div>
    </form>}
    {disabled && <p className="muted fine">Сохраните изменения перед переключением, созданием или импортом.</p>}
  </section>;
}

export function ModelFields({ persona, catalog, update }: { persona: Persona; catalog: Catalog; update: (patch: Partial<Persona>) => void }) {
  const groups = [
    ['chat_model_id', 'Языковая модель', catalog.registry.llm_models],
    ['image_model_id', 'Графическая модель', catalog.registry.image_models],
    ['workflow_id', 'Workflow', catalog.registry.workflows],
  ] as const;
  const available = (field: ModelField, option: Option) => field === 'workflow_id'
    ? option.demo : option.enabled && option.provider === 'mock';
  return <section className="surface form-section">
    <h2>Модели и параметры</h2>
    <div className="form-grid">
      {groups.map(([field, label, options]) => {
        const requested = persona[field] ?? catalog.defaults[field];
        const selected = options.find(option => option.id === requested);
        return <label key={field}>{label}<select value={persona[field] ?? ''} onChange={event => update({ [field]: event.target.value || null })}>
          <option value="">Наследовать · {options.find(option => option.id === catalog.defaults[field])?.label ?? (catalog.defaults[field] || 'по умолчанию')}</option>
          {persona[field] && !options.some(option => option.id === persona[field]) && <option value={persona[field]}>{persona[field]} · отсутствует</option>}
          {options.map(option => <option value={option.id} key={option.id} disabled={!available(field, option)}>
            {option.label || option.id}{!available(field, option) ? ' · недоступно' : ''}
          </option>)}
        </select>
          {requested && (!selected || !available(field, selected)) && <span className="error" role="alert">
            {selected ? 'Недоступно' : 'Отсутствует в реестре'} · {requested}
          </span>}
        </label>;
      })}
      <label>Temperature<input type="number" step="any" min={0} max={2} value={persona.temperature ?? ''}
        placeholder={String(catalog.defaults.temperature)} onChange={event => update({ temperature: event.target.value === '' ? null : event.target.valueAsNumber })} /></label>
      <label>Context Length<input type="number" min={128} max={262144} value={persona.context_length ?? ''}
        placeholder={String(catalog.defaults.context_length)} onChange={event => update({ context_length: event.target.value === '' ? null : event.target.valueAsNumber })} /></label>
    </div>
    <p className="muted fine">Пустые поля наследуют значения активного глобального пресета. Локальные модели Ollama выбираются в самом чате. Температура и контекст применяются к его ответам.</p>
  </section>;
}

export async function importPersona(file: File) {
  if (file.size > 1024 * 1024) throw new Error('Файл конфигурации должен быть до 1 МБ.');
  let configuration: unknown;
  try { configuration = JSON.parse(await file.text()); }
  catch { throw new Error('Не удалось прочитать JSON.'); }
  await request('/personas/import', 'POST', configuration);
}
